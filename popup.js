const DEFAULT_CONFIG = {
  enabled: true,
  pattern: 'living',
  rhythm: 'alive',
  scale: 1,
  speed: 1.0,
  sparkles: true,
  showLabel: true,
  shyMouse: true,
  autoDetect: false,
  ccsPort: 9333,
};

const els = {
  enabled: document.getElementById('enabled'),
  pattern: document.getElementById('pattern'),
  rhythm: document.getElementById('rhythm'),
  scale: document.getElementById('scale'),
  scaleVal: document.getElementById('scaleVal'),
  speed: document.getElementById('speed'),
  speedVal: document.getElementById('speedVal'),
  sparkles: document.getElementById('sparkles'),
  showLabel: document.getElementById('showLabel'),
  shyMouse: document.getElementById('shyMouse'),
  autoDetect: document.getElementById('autoDetect'),
  ccsDot: document.getElementById('ccsDot'),
  ccsStatus: document.getElementById('ccsStatus'),
  ccsPort: document.getElementById('ccsPort'),
  extVersion: document.getElementById('extVersion'),
  updateBanner: document.getElementById('updateBanner'),
  updateVer: document.getElementById('updateVer'),
  demoBtn: document.getElementById('demoBtn'),
  hint: document.getElementById('hint'),
};

const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/MikhailUshakovv/ai-cursor/main/manifest.json';
const UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;

function isNewerVersion(remote, local) {
  const pr = String(remote || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pl = String(local || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pr.length, pl.length);
  for (let i = 0; i < len; i++) {
    const a = pr[i] || 0;
    const b = pl[i] || 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return false;
}

function showUpdateIfNewer(remoteVer) {
  const localVer = chrome.runtime.getManifest().version || '0.0.0';
  if (remoteVer && isNewerVersion(remoteVer, localVer)) {
    els.updateVer.textContent = `v${remoteVer}`;
    els.updateBanner.hidden = false;
  } else {
    els.updateBanner.hidden = true;
  }
}

async function checkForUpdates() {
  chrome.storage.local.get({ aiCursorUpdateCache: null }, async ({ aiCursorUpdateCache }) => {
    const now = Date.now();
    if (aiCursorUpdateCache && typeof aiCursorUpdateCache.checkedAt === 'number') {
      showUpdateIfNewer(aiCursorUpdateCache.version);
      if (now - aiCursorUpdateCache.checkedAt < UPDATE_CHECK_TTL_MS) return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(`${UPDATE_MANIFEST_URL}?t=${now}`, { signal: ctrl.signal });
      if (!res.ok) return;
      const data = await res.json();
      const remoteVer = data && data.version ? String(data.version) : null;
      if (remoteVer) {
        chrome.storage.local.set({ aiCursorUpdateCache: { version: remoteVer, checkedAt: now } });
        showUpdateIfNewer(remoteVer);
      }
    } catch (_) {
      // Offline or blocked — stay silent
    } finally {
      clearTimeout(timer);
    }
  });
}

function refreshCcsStatus() {
  chrome.runtime.sendMessage({ type: 'AI_CURSOR_STATUS_GET' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      els.ccsDot.classList.remove('connected');
      els.ccsStatus.textContent = 'CCS: нет ответа';
      return;
    }
    if (res.connected) {
      els.ccsDot.classList.add('connected');
      els.ccsStatus.textContent = 'CCS: подключён';
    } else {
      els.ccsDot.classList.remove('connected');
      els.ccsStatus.textContent = 'CCS: ожидает MCP…';
    }
  });
}

function updateLabels() {
  const s = Number(els.scale.value) || 1;
  els.scaleVal.textContent = `${s}× (~${s * 44} px)`;
  els.speedVal.textContent = `${Number(els.speed.value).toFixed(1)}×`;
}

function save(partial) {
  chrome.storage.local.set(partial);
}

chrome.storage.local.get(DEFAULT_CONFIG, (cfg) => {
  els.enabled.checked = Boolean(cfg.enabled);
  els.pattern.value = cfg.pattern;
  els.rhythm.value = cfg.rhythm || 'alive';
  els.scale.value = cfg.scale || 1;
  els.speed.value = cfg.speed;
  els.sparkles.checked = Boolean(cfg.sparkles);
  els.showLabel.checked = Boolean(cfg.showLabel);
  els.shyMouse.checked = cfg.shyMouse !== false;
  els.autoDetect.checked = Boolean(cfg.autoDetect);
  els.ccsPort.value = Number(cfg.ccsPort) || 9333;
  if (els.extVersion) {
    els.extVersion.textContent = `v${chrome.runtime.getManifest().version || ''}`;
  }
  updateLabels();
  refreshCcsStatus();
  checkForUpdates();
});

els.enabled.addEventListener('change', () => save({ enabled: els.enabled.checked }));
els.pattern.addEventListener('change', () => save({ pattern: els.pattern.value }));
els.rhythm.addEventListener('change', () => save({ rhythm: els.rhythm.value }));
els.scale.addEventListener('input', () => {
  updateLabels();
  save({ scale: Number(els.scale.value) });
});
els.speed.addEventListener('input', () => {
  updateLabels();
  save({ speed: Number(els.speed.value) });
});
els.sparkles.addEventListener('change', () => save({ sparkles: els.sparkles.checked }));
els.showLabel.addEventListener('change', () => save({ showLabel: els.showLabel.checked }));
els.shyMouse.addEventListener('change', () => save({ shyMouse: els.shyMouse.checked }));
els.autoDetect.addEventListener('change', () => save({ autoDetect: els.autoDetect.checked }));
els.ccsPort.addEventListener('change', () => {
  const port = Math.max(1024, Math.min(65535, Number(els.ccsPort.value) || 9333));
  els.ccsPort.value = port;
  save({ ccsPort: port });
  chrome.runtime.sendMessage({ type: 'AI_CURSOR_RECONNECT', port }, () => {
    setTimeout(refreshCcsStatus, 450);
  });
});

els.demoBtn.addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab || !tab.id) return;
    chrome.tabs.sendMessage(tab.id, { type: 'AI_CURSOR_DEMO' }, () => {
      if (chrome.runtime.lastError) {
        els.hint.textContent = 'Обнови вкладку (F5) и попробуй снова';
      } else {
        els.hint.textContent = 'Демо запущено на текущей вкладке!';
      }
    });
  });
});
