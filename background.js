const DEFAULT_PORT = 9333;
const IDLE_AFTER_MS = 1400;
const PRESENCE_TIMEOUT_MS = 25000;
const KEEPALIVE_ALARM = 'ccs-keepalive';

let ws = null;
let currentPort = DEFAULT_PORT;
let reconnectTimer = null;
let reconnectAttempt = 0;
let lastError = '';
let inFlight = 0;
let lastTabId = null;
let activeAgentTabId = null;
let idleTimer = null;
let presenceTimer = null;
let lastCapturedHash = '';
let lastCapturedUrl = '';

function quickFingerprint(str = '') {
  const len = str.length;
  return `${len}:${str.slice(0, 64)}:${str.slice(Math.floor(len / 2), Math.floor(len / 2) + 64)}:${str.slice(-64)}`;
}

async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function cropCapturedDataUrl(dataUrl, cropRect, viewport, format, quality) {
  if (!cropRect || !viewport || !viewport.w || !viewport.h || typeof OffscreenCanvas !== 'function') {
    return null;
  }
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  try {
    const sx = bmp.width / viewport.w;
    const sy = bmp.height / viewport.h;
    const pad = 16;
    const x = Math.max(0, Math.floor((cropRect.x - pad) * sx));
    const y = Math.max(0, Math.floor((cropRect.y - pad) * sy));
    const x2 = Math.min(bmp.width, Math.ceil((cropRect.x + cropRect.w + pad) * sx));
    const y2 = Math.min(bmp.height, Math.ceil((cropRect.y + cropRect.h + pad) * sy));
    const w = x2 - x;
    const h = y2 - y;
    if (w < 16 || h < 16) return null;

    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, x, y, w, h, 0, 0, w, h);
    const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
    const outBlob = await canvas.convertToBlob(
      format === 'png' ? { type: mimeType } : { type: mimeType, quality: quality / 100 }
    );
    return { data: await blobToBase64(outBlob), mimeType };
  } finally {
    bmp.close();
  }
}

function isRestrictedUrl(url = '') {
  return /^(chrome|opera|edge|brave|vivaldi|devtools|chrome-extension|moz-extension|about|view-source):/i.test(url) ||
    /^https?:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url);
}

function sendWs(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function cancelIdle() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdle(tabId) {
  cancelIdle();
  if (typeof tabId !== 'number') return;
  lastTabId = tabId;
  idleTimer = setTimeout(() => {
    if (inFlight > 0) {
      scheduleIdle(lastTabId);
      return;
    }
    sendCursorQuiet(lastTabId, { action: 'busy', value: false });
    sendCursorQuiet(lastTabId, { action: 'idle', force: true });
  }, IDLE_AFTER_MS);
}

function sendCursorQuiet(tabId, cmd) {
  if (typeof tabId !== 'number') return;
  chrome.tabs.sendMessage(tabId, { type: 'AI_CURSOR_CMD', cmd }).catch(() => {});
}

function sendActiveQuiet(tabId, active) {
  if (typeof tabId !== 'number') return;
  chrome.tabs.sendMessage(tabId, { type: 'AI_CURSOR_ACTIVE', active: Boolean(active) }).catch(() => {});
}

function cancelPresence() {
  if (presenceTimer) {
    clearTimeout(presenceTimer);
    presenceTimer = null;
  }
}

function deactivateAgentCursor() {
  cancelIdle();
  cancelPresence();
  if (typeof activeAgentTabId === 'number') {
    sendActiveQuiet(activeAgentTabId, false);
    activeAgentTabId = null;
  }
}

function schedulePresenceTimeout(tabId) {
  cancelPresence();
  presenceTimer = setTimeout(() => {
    if (inFlight > 0) {
      schedulePresenceTimeout(tabId);
      return;
    }
    if (activeAgentTabId === tabId) {
      deactivateAgentCursor();
    }
  }, PRESENCE_TIMEOUT_MS);
}

function markAgentTabActive(tabId) {
  if (typeof tabId !== 'number') return;
  if (typeof activeAgentTabId === 'number' && activeAgentTabId !== tabId) {
    sendActiveQuiet(activeAgentTabId, false);
  }
  activeAgentTabId = tabId;
  lastTabId = tabId;
  sendActiveQuiet(tabId, true);
  schedulePresenceTimeout(tabId);
}

async function resolveTabId(requestedTabId) {
  if (typeof requestedTabId === 'number') {
    const tab = await chrome.tabs.get(requestedTabId);
    return tab;
  }
  const active = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active[0] && !isRestrictedUrl(active[0].url)) return active[0];
  const all = await chrome.tabs.query({ active: true });
  const usable = all.find((t) => !isRestrictedUrl(t.url));
  if (usable) return usable;
  const anyUsable = (await chrome.tabs.query({})).find((t) => !isRestrictedUrl(t.url));
  if (anyUsable) return anyUsable;
  return active[0] || null;
}

async function ensureInjectedAndSend(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (err) {
    const msg = err?.message || '';
    if (!/Receiving end does not exist|Could not establish connection/i.test(msg)) {
      throw err;
    }
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js', 'ccs-agent.js'],
    });
    return await chrome.tabs.sendMessage(tabId, payload);
  }
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (tab) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(tab);
    };
    const onUpdated = (id, info, tab) => {
      if (id === tabId && info.status === 'complete') finish(tab);
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    const timer = setTimeout(async () => {
      try {
        finish(await chrome.tabs.get(tabId));
      } catch (_) {
        finish(null);
      }
    }, timeoutMs);
  });
}

async function handleRpc(method, params = {}) {
  if (method === 'tabs.list') {
    const tabs = await chrome.tabs.query({});
    return {
      ok: true,
      tabs: tabs.map((t) => ({
        id: t.id,
        active: Boolean(t.active),
        title: t.title || '',
        url: t.url || '',
        restricted: isRestrictedUrl(t.url || ''),
      })),
    };
  }

  if (method === 'tabs.navigate') {
    const url = String(params.url || '').trim();
    if (!url) return { ok: false, error: 'url is required' };

    let tab = null;
    if (params.newTab) {
      tab = await chrome.tabs.create({ url, active: true });
    } else {
      const target = await resolveTabId(params.tabId);
      if (!target) {
        tab = await chrome.tabs.create({ url, active: true });
      } else {
        sendCursorQuiet(target.id, { action: 'wait', label: 'перехожу…' });
        tab = await chrome.tabs.update(target.id, { url, active: true });
      }
    }
    const loaded = await waitForTabComplete(tab.id, Number(params.timeoutMs) || 15000);
    markAgentTabActive(tab.id);
    return {
      ok: true,
      tabId: tab.id,
      title: loaded?.title || tab.title || '',
      url: loaded?.url || url,
    };
  }

  if (method === 'tabs.screenshot') {
    const tab = await resolveTabId(params.tabId);
    if (!tab) return { ok: false, error: 'No tab available for screenshot.' };
    if (isRestrictedUrl(tab.url || '')) {
      return { ok: false, error: `Cannot capture restricted page: ${tab.url}` };
    }
    if (!tab.active) {
      await chrome.tabs.update(tab.id, { active: true });
      await new Promise((r) => setTimeout(r, 160));
    }

    // Wait for visible images to decode and 2 rAF ticks to commit a fresh compositor frame
    let paintedUrl = tab.url || '';
    let cropRect = null;
    let viewport = null;
    const paintArgs = {
      cropRef: params.ref || undefined,
      cropSelector: params.selector || undefined,
      cropMedia: Boolean(params.cropMedia),
    };
    try {
      const paint = await ensureInjectedAndSend(tab.id, { type: 'CCS_CMD', action: 'wait_for_paint', args: paintArgs });
      if (paint) {
        if (paint.url) paintedUrl = paint.url;
        if (paint.cropRect) cropRect = paint.cropRect;
        if (paint.viewport) viewport = paint.viewport;
      }
    } catch (_) {
      // Ignore if page is mid-navigation or cannot accept content scripts
    }
    await new Promise((r) => setTimeout(r, 120));

    const format = params.format === 'png' ? 'png' : 'jpeg';
    const quality = Math.max(20, Math.min(100, Number(params.quality) || 70));
    const options = format === 'png' ? { format: 'png' } : { format: 'jpeg', quality };
    let dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, options);
    let fp = quickFingerprint(dataUrl);

    // Retry once if Opera returned the exact same cached frame after URL changed
    if (fp === lastCapturedHash && paintedUrl && paintedUrl !== lastCapturedUrl) {
      await new Promise((r) => setTimeout(r, 320));
      try {
        const paint2 = await ensureInjectedAndSend(tab.id, { type: 'CCS_CMD', action: 'wait_for_paint', args: paintArgs });
        if (paint2?.cropRect) cropRect = paint2.cropRect;
        if (paint2?.viewport) viewport = paint2.viewport;
      } catch (_) {}
      dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, options);
      fp = quickFingerprint(dataUrl);
    }

    lastCapturedHash = fp;
    lastCapturedUrl = paintedUrl;

    let data = '';
    let mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
    let cropped = false;
    if (cropRect && viewport) {
      try {
        const res = await cropCapturedDataUrl(dataUrl, cropRect, viewport, format, quality);
        if (res && res.data) {
          data = res.data;
          mimeType = res.mimeType;
          cropped = true;
        }
      } catch (_) {
        // Fallback to full frame if OffscreenCanvas crop fails
      }
    }
    if (!data) {
      const comma = dataUrl.indexOf(',');
      data = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    }

    // Show celebratory camera corner flash AFTER capture so the image stays clean
    markAgentTabActive(tab.id);
    sendCursorQuiet(tab.id, { action: 'capture', label: 'смотрю картинку…' });
    return { ok: true, tabId: tab.id, mimeType, data, cropped };
  }

  if (method.startsWith('dom.')) {
    const action = method.slice(4);
    const tab = await resolveTabId(params.tabId);
    if (!tab) return { ok: false, error: 'No browser tab found.' };
    if (isRestrictedUrl(tab.url || '')) {
      return { ok: false, error: `Content scripts cannot access restricted page: ${tab.url}` };
    }
    markAgentTabActive(tab.id);
    cancelIdle();
    inFlight += 1;
    sendCursorQuiet(tab.id, { action: 'busy', value: true });
    try {
      const res = await ensureInjectedAndSend(tab.id, { type: 'CCS_CMD', action, args: params });
      // Ensure newly-injected content script also gets active=true
      sendActiveQuiet(tab.id, true);
      return res || { ok: false, error: 'Empty response from content script.' };
    } finally {
      inFlight = Math.max(0, inFlight - 1);
      if (inFlight === 0) {
        scheduleIdle(tab.id);
        schedulePresenceTimeout(tab.id);
      }
    }
  }

  return { ok: false, error: `Unknown RPC method: ${method}` };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delays = [1000, 2000, 5000];
  const wait = delays[Math.min(reconnectAttempt, delays.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, wait);
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const url = `ws://127.0.0.1:${currentPort}`;
  try {
    ws = new WebSocket(url);
  } catch (err) {
    lastError = err?.message || String(err);
    scheduleReconnect();
    return;
  }

  ws.addEventListener('open', () => {
    reconnectAttempt = 0;
    lastError = '';
    sendWs({ type: 'hello', version: '3.0.0' });
  });

  ws.addEventListener('message', async (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch (_) {
      return;
    }
    if (!msg) return;
    if (msg.type === 'ping') {
      sendWs({ type: 'pong', t: msg.t || Date.now() });
      return;
    }
    if (msg.id !== undefined && msg.method) {
      try {
        const result = await handleRpc(msg.method, msg.params || {});
        sendWs({ id: msg.id, result });
      } catch (err) {
        sendWs({ id: msg.id, result: { ok: false, error: err?.message || String(err) } });
      }
    }
  });

  ws.addEventListener('close', () => {
    ws = null;
    deactivateAgentCursor();
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    lastError = `Нет связи с ws://127.0.0.1:${currentPort}`;
  });
}

function reconnectWithPort(port) {
  const next = Math.max(1024, Math.min(65535, Number(port) || DEFAULT_PORT));
  if (next === currentPort && ws && ws.readyState === WebSocket.OPEN) return;
  currentPort = next;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    try { ws.close(); } catch (_) {}
    ws = null;
  }
  reconnectAttempt = 0;
  connect();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === 'AI_CURSOR_STATUS_GET') {
    sendResponse({
      connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
      activeTabId: activeAgentTabId,
      port: currentPort,
      lastError,
    });
    return;
  }
  if (msg.type === 'AI_CURSOR_TAB_STATE') {
    const wsOpen = Boolean(ws && ws.readyState === WebSocket.OPEN);
    sendResponse({
      active: Boolean(wsOpen && sender.tab && sender.tab.id === activeAgentTabId),
    });
    return;
  }
  if (msg.type === 'AI_CURSOR_RECONNECT') {
    reconnectWithPort(msg.port || currentPort);
    sendResponse({ ok: true });
    return;
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.ccsPort) {
    reconnectWithPort(changes.ccsPort.newValue);
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    if (!ws || ws.readyState === WebSocket.CLOSED) connect();
    else if (ws.readyState === WebSocket.OPEN) sendWs({ type: 'ping', t: Date.now() });
  }
});

chrome.storage.local.get({ ccsPort: DEFAULT_PORT }, (cfg) => {
  currentPort = Math.max(1024, Math.min(65535, Number(cfg.ccsPort) || DEFAULT_PORT));
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 1 });
  connect();
});
