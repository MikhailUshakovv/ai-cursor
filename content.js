(() => {
  if (window.__aiTreeCursorContentLoaded) return;
  window.__aiTreeCursorContentLoaded = true;

  // Cross-world instance token so reloading the extension cleanly retires any orphaned overlay
  const INSTANCE_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  document.documentElement.dataset.aiCursorInstance = INSTANCE_ID;
  let disposed = false;

  function isAlive() {
    return !disposed && document.documentElement.dataset.aiCursorInstance === INSTANCE_ID;
  }

  const DEFAULT_CONFIG = {
    enabled: true,
    pattern: 'living', // 'living' | 'mixed' | 'lissajous' | 'wander' | 'orbit' | 'corner'
    rhythm: 'alive',   // 'alive' (0.5s orbit) | 'fast'
    scale: 1, // integer pixel multiplier: 1 = ~44px crisp, 2 = ~88px big
    speed: 1.0,
    sparkles: true,
    showLabel: true,
    shyMouse: true,
    autoDetect: false,
  };

  // Exact native sprite grids + base integer pixel multiplier so all 5 match visually
  const SPRITE_META = {
    default: { w: 18, h: 20, base: 2, hx: 0.0833, hy: 0.05 },
    hover:   { w: 20, h: 22, base: 2, hx: 0.15,   hy: 0.1591 },
    click:   { w: 46, h: 44, base: 1, hx: 0.2065, hy: 0.2386 },
    text:    { w: 22, h: 46, base: 1, hx: 0.5,    hy: 0.5 },
    wait:    { w: 38, h: 38, base: 1, hx: 0.5,    hy: 0.5 },
  };

  const SPRITES = {
    default: chrome.runtime.getURL('assets/default.png'),
    hover: chrome.runtime.getURL('assets/hover.png'),
    click: chrome.runtime.getURL('assets/click.png'),
    text: chrome.runtime.getURL('assets/text.png'),
    wait: chrome.runtime.getURL('assets/wait.png'),
  };

  // Strict animation priorities
  const PRIORITY = {
    idle: 1,
    move: 2,
    hover: 2,
    wait: 3,
    search: 3,
    capture: 3,
    scroll: 4,
    orbit: 4,
    type: 4,
    click: 4,
    select: 4,
    drag: 4,
    searchFound: 4,
    error: 4,
  };

  let config = { ...DEFAULT_CONFIG };

  function injectPageBridge() {
    try {
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('page-bridge.js');
      s.onload = () => s.remove();
      (document.head || document.documentElement).appendChild(s);
    } catch (_) {
      // Ignore pages with strict script policies
    }
  }

  // Shadow DOM overlay
  const host = document.createElement('div');
  host.id = '__ai-tree-cursor-host';
  host.style.cssText =
    'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;overflow:hidden;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    canvas.fx {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      pointer-events: none;
    }
    .cursor-wrap {
      position: fixed;
      left: 0;
      top: 0;
      pointer-events: none;
      will-change: transform, opacity;
      opacity: 1;
      transition: opacity 0.22s ease;
    }
    .cursor-wrap.hidden {
      opacity: 0;
    }
    .sprite {
      position: absolute;
      left: 0;
      top: 0;
      display: block;
      image-rendering: pixelated;
      image-rendering: crisp-edges;
      filter: drop-shadow(0 2px 5px rgba(0, 0, 0, 0.32));
      user-select: none;
      -webkit-user-drag: none;
      will-change: transform, opacity, filter;
      pointer-events: none;
    }
    .label {
      position: fixed;
      left: 0;
      top: 0;
      pointer-events: none;
      font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: #fff6d6;
      background: rgba(18, 32, 26, 0.9);
      border: 1px solid rgba(255, 209, 102, 0.55);
      border-radius: 999px;
      padding: 3px 9px;
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.35);
      white-space: nowrap;
      opacity: 0;
      transform: translate(-9999px, -9999px);
      transition: opacity 0.18s ease;
      backdrop-filter: blur(4px);
    }
    .label.visible { opacity: 1; }
  `;

  const canvas = document.createElement('canvas');
  canvas.className = 'fx';
  const ctx = canvas.getContext('2d');

  const cursorWrap = document.createElement('div');
  cursorWrap.className = 'cursor-wrap';

  // Dual sprite layers for smooth crossfades preserving crisp pixelated rendering
  const imgA = document.createElement('img');
  imgA.className = 'sprite';
  imgA.src = SPRITES.default;
  imgA.draggable = false;

  const imgB = document.createElement('img');
  imgB.className = 'sprite';
  imgB.src = SPRITES.default;
  imgB.style.opacity = '0';
  imgB.draggable = false;

  const labelEl = document.createElement('div');
  labelEl.className = 'label';

  cursorWrap.appendChild(imgA);
  cursorWrap.appendChild(imgB);
  shadow.appendChild(style);
  shadow.appendChild(canvas);
  shadow.appendChild(cursorWrap);
  shadow.appendChild(labelEl);

  function mountHost() {
    document.querySelectorAll('#__ai-tree-cursor-host').forEach((node) => {
      if (node !== host) node.remove();
    });
    if (!document.documentElement.contains(host)) {
      document.documentElement.appendChild(host);
    }
  }

  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function getSpriteDimensions(pose) {
    const m = SPRITE_META[pose] || SPRITE_META.default;
    const userScale = Math.max(1, Math.min(3, Math.round(Number(config.scale) || 1)));
    const mult = m.base * userScale;
    return { width: m.w * mult, height: m.h * mult, hx: m.hx, hy: m.hy };
  }

  function positionLayer(el, pose, hotspotAnchor) {
    const d = getSpriteDimensions(pose);
    el.style.width = `${d.width}px`;
    el.style.height = `${d.height}px`;
    // Align this layer's hotspot to the wrapper origin (0,0) = exact cursor (x, y)
    const ox = Math.round(d.hx * d.width);
    const oy = Math.round(d.hy * d.height);
    el.style.left = `${-ox}px`;
    el.style.top = `${-oy}px`;
    el.style.transformOrigin = `${ox}px ${oy}px`;
    return d;
  }

  // Runtime state
  let x = Math.round(window.innerWidth * 0.5);
  let y = Math.round(window.innerHeight * 0.45);
  let vx = 0;
  let vy = 0;
  let targetX = x;
  let targetY = y;

  let currentPose = 'default';
  let prevPose = 'default';
  let poseTransitionStart = 0;
  let poseTransitionMs = 180;
  let activeLayer = 'A';

  let mode = 'idle';
  let modeStart = performance.now();
  let modeUntil = 0;
  let busyLock = false;
  let agentActive = false;
  let demoActive = false;

  // Living creature page-aware idle state
  let nextHint = null; // { x, y, rect, ts }
  let livingQueue = []; // [{ x, y, pauseMs, perch, spark }]
  let livingCurrent = null;
  let livingHoldUntil = 0;
  let livingPerched = false;
  let livingLastKind = '';
  let lastDodgeAt = 0;
  let idleBlinkAt = performance.now() + 3500;
  let currentTilt = 0;

  // Idle adaptive state
  let idleStart = performance.now();
  let idleTime = 0;
  let idlePauseUntil = 0;
  let idleNextPauseAt = performance.now() + 11500;
  let mixedPhase = 'lissajous';
  let mixedSwitchAt = 0;
  let wanderNextAt = 0;
  let wanderTarget = { x, y };

  // Mode-specific states
  let hoverKind = 'generic'; // 'link' | 'button' | 'input' | 'toggle' | 'generic'
  let hoverHopStart = 0;
  let hoverRect = null;

  let clickKind = 'button';
  let clickRect = null;

  let orbitCenter = { x, y, rx: 72, ry: 36 };
  let orbitAngle = 0;

  let typePulseUntil = 0;
  let typePulsePhase = 0;
  let typeFinishFlashAt = 0;

  let scrollOffsetY = 0;
  let scrollVelY = 0;
  let scrollStopAt = 0;
  let lastScrollY = window.scrollY;
  let scrollTrailTimer = 0;

  let dragStart = null;
  let dragTarget = null;
  let dragTargetRect = null;
  let dragProgress = 0;
  let dragSpeed = 1.15;
  let dragSway = 0;
  let dragFinishBurstDone = false;

  let captureFlashUntil = 0;
  const captureFlashDur = 560;
  let errorShakeUntil = 0;
  const errorShakeDur = 420;

  let searchWave = null; // { ox, oy, radius, maxRadius, speed, target, hit }

  let labelText = '';
  let labelUntil = 0;
  let spinAngle = 0;
  let sparkleAccum = 0;
  let pendingAction = null;
  let demoTimers = [];

  // Canvas FX pools
  const particles = [];
  const ripples = [];
  const contourPulses = [];
  const flashes = [];

  const SPARKLE_COLORS = ['#ffe066', '#fff3b0', '#ff6b6b', '#ffffff', '#72efdd'];

  function spawnSparkle(px, py, opts = {}) {
    if (!config.sparkles) return;
    if (particles.length > 220) particles.shift();
    const angle = typeof opts.angle === 'number' ? opts.angle : Math.random() * Math.PI * 2;
    const speed = typeof opts.speed === 'number'
      ? opts.speed
      : opts.burst
        ? 48 + Math.random() * 145
        : 8 + Math.random() * 26;
    const size = opts.size || (opts.burst ? (Math.random() < 0.5 ? 4 : 3) : (Math.random() < 0.4 ? 3 : 2));
    const color = opts.color || (opts.burst
      ? SPARKLE_COLORS[Math.floor(Math.random() * SPARKLE_COLORS.length)]
      : Math.random() < 0.65
        ? '#ffffff'
        : '#ffe066');
    particles.push({
      x: px,
      y: py,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed + (opts.gravity ?? (opts.burst ? -18 : 16)),
      life: 0,
      maxLife: opts.maxLife || (opts.burst ? 0.45 + Math.random() * 0.35 : 0.65 + Math.random() * 0.55),
      size,
      color,
    });
  }

  function spawnRipple(px, py, maxR = 38, color = 'rgba(255, 224, 102, ') {
    ripples.push({ x: px, y: py, life: 0, maxLife: 0.48, maxR, color });
  }

  function spawnContourPulse(rect, fill = false, maxLife = 0.55) {
    if (!rect) return;
    contourPulses.push({
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      fill: Boolean(fill),
      life: 0,
      maxLife,
    });
  }

  function spawnStarFlash(px, py, radius = 18) {
    flashes.push({ x: px, y: py, life: 0, maxLife: 0.34, radius });
  }

  function dissolveWreathBurst(px, py) {
    for (let i = 0; i < 20; i++) {
      const a = (Math.PI * 2 * i) / 20 + (Math.random() - 0.5) * 0.2;
      spawnSparkle(px + Math.cos(a) * 16, py + Math.sin(a) * 16, {
        angle: a,
        speed: 42 + Math.random() * 68,
        size: i % 2 === 0 ? 3 : 2,
        gravity: 8,
        color: i % 3 === 0 ? '#ffe066' : i % 3 === 1 ? '#ffffff' : '#ff6b6b',
        maxLife: 0.5 + Math.random() * 0.25,
      });
    }
  }

  function setPose(nextPose, durationMs = 190) {
    if (currentPose === nextPose) return;
    const leavingWait = currentPose === 'wait' && nextPose !== 'wait';
    prevPose = currentPose;
    currentPose = nextPose;
    poseTransitionStart = performance.now();
    poseTransitionMs = durationMs;

    // Flip front/back layers for crossfade
    const incoming = activeLayer === 'A' ? imgB : imgA;
    const outgoing = activeLayer === 'A' ? imgA : imgB;
    activeLayer = activeLayer === 'A' ? 'B' : 'A';

    incoming.src = SPRITES[nextPose] || SPRITES.default;
    positionLayer(incoming, nextPose);
    positionLayer(outgoing, prevPose);

    if (leavingWait) {
      dissolveWreathBurst(x, y);
    }
  }

  function showLabel(text, durationMs = 1800) {
    labelText = text || '';
    labelUntil = text ? performance.now() + durationMs : 0;
  }

  function clearDemo() {
    for (const id of demoTimers) clearTimeout(id);
    demoTimers = [];
  }

  function isCursorVisible() {
    return Boolean(config.enabled && (agentActive || demoActive));
  }

  function clearFx() {
    labelEl.classList.remove('visible');
    particles.length = 0;
    ripples.length = 0;
    contourPulses.length = 0;
    flashes.length = 0;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  }

  function applyConfig() {
    positionLayer(imgA, activeLayer === 'A' ? currentPose : prevPose);
    positionLayer(imgB, activeLayer === 'B' ? currentPose : prevPose);
    const show = isCursorVisible();
    cursorWrap.classList.toggle('hidden', !show);
    if (!show) {
      clearFx();
    }
  }

  function setAgentActive(active) {
    const next = Boolean(active);
    if (next === agentActive) return;
    agentActive = next;
    if (agentActive) {
      applyConfig();
      if (config.enabled) {
        spawnStarFlash(x, y, 20);
        if (config.sparkles) {
          for (let i = 0; i < 10; i++) {
            spawnSparkle(x, y, { burst: true, speed: 55 + Math.random() * 65 });
          }
        }
      }
    } else {
      busyLock = false;
      livingQueue = [];
      livingCurrent = null;
      livingPerched = false;
      applyConfig();
    }
  }

  function setNextHint(hint) {
    if (!hint || typeof hint.x !== 'number' || typeof hint.y !== 'number') return;
    const p = clampPt(hint.x, hint.y);
    nextHint = {
      x: p.x,
      y: p.y,
      rect: hint.rect || null,
      ts: performance.now(),
    };
  }

  function canPreempt(nextMode, force = false) {
    if (force) return true;
    const now = performance.now();
    if (nextMode === 'idle') {
      if (busyLock) return false;
      if (mode !== 'idle' && modeUntil > now) return false;
      return true;
    }
    if (mode === 'idle' || modeUntil <= now) return true;
    return (PRIORITY[nextMode] || 1) >= (PRIORITY[mode] || 1);
  }

  function clampPt(px, py) {
    return {
      x: Math.max(16, Math.min(window.innerWidth - 16, px)),
      y: Math.max(16, Math.min(window.innerHeight - 16, py)),
    };
  }

  function enterIdle(force = false) {
    if (!canPreempt('idle', force)) return;
    if (mode !== 'idle') {
      idleStart = performance.now();
      idleNextPauseAt = idleStart + 10800 + Math.random() * 2500;
      idlePauseUntil = 0;
      livingQueue = [];
      livingCurrent = null;
      livingHoldUntil = 0;
      livingPerched = false;
    }
    mode = 'idle';
    modeStart = performance.now();
    modeUntil = 0;
    pendingAction = null;
    searchWave = null;
    setPose('default', 220);
    showLabel('', 0);
  }

  function startSearchWave(originX, originY, target = null) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxR = Math.hypot(
      Math.max(originX, vw - originX),
      Math.max(originY, vh - originY)
    ) + 24;
    searchWave = {
      ox: originX,
      oy: originY,
      radius: 10,
      maxRadius: maxR,
      speed: Math.max(420, maxR * 1.15), // completes full sweep in ~0.85s
      target: target || null, // { x, y, rect }
      hit: false,
    };
  }

  function lightUpSearchTarget(t) {
    if (!t) return;
    if (t.rect) {
      contourPulses.push({
        x: t.rect.x,
        y: t.rect.y,
        w: t.rect.w,
        h: t.rect.h,
        life: 0,
        maxLife: 0.95,
        fill: true,
      });
    }
    spawnRipple(t.x, t.y, 44, 'rgba(114, 239, 221, ');
    spawnStarFlash(t.x, t.y, 22);
    for (let i = 0; i < 12; i++) {
      spawnSparkle(t.x, t.y, {
        burst: true,
        speed: 45 + Math.random() * 95,
        color: i % 2 === 0 ? '#ffe066' : '#72efdd',
        gravity: -8,
      });
    }
  }

  function handleCommand(cmd) {
    if (!isAlive()) {
      dispose();
      return;
    }
    if (!cmd || typeof cmd.action !== 'string') return;
    const now = performance.now();

    if (cmd.action === 'setActive') {
      setAgentActive(Boolean(cmd.active));
      return;
    }
    if (cmd.action === 'nextHint') {
      setNextHint(cmd);
      return;
    }
    if (cmd.nextHint) {
      setNextHint(cmd.nextHint);
    }
    if (cmd.action === 'busy') {
      busyLock = Boolean(cmd.value);
      if (busyLock && config.enabled && !agentActive && !demoActive) {
        setAgentActive(true);
      }
      return;
    }
    if (cmd.action === 'setEnabled') {
      config.enabled = Boolean(cmd.enabled);
      applyConfig();
      chrome.storage.local.set({ enabled: config.enabled }).catch(() => {});
      return;
    }
    if (cmd.action === 'setConfig' && cmd.config) {
      config = { ...config, ...cmd.config };
      applyConfig();
      chrome.storage.local.set(cmd.config).catch(() => {});
      return;
    }
    if (cmd.action === 'demo') {
      runDemo();
      return;
    }

    if (!config.enabled) return;

    const act = cmd.action;
    if (act === 'idle') {
      enterIdle(Boolean(cmd.force));
      return;
    }

    // Wake cursor on any explicit agent/API action
    if (!agentActive && !demoActive) {
      setAgentActive(true);
    }

    if (!canPreempt(act, Boolean(cmd.force))) return;

    switch (act) {
      case 'moveTo': {
        if (typeof cmd.x === 'number' && typeof cmd.y === 'number') {
          const p = clampPt(cmd.x, cmd.y);
          targetX = p.x;
          targetY = p.y;
          mode = 'move';
          modeStart = now;
          modeUntil = now + 2600;
          setPose('default', 160);
          pendingAction = null;
          if (cmd.label) showLabel(cmd.label, 2200);
        }
        break;
      }

      case 'hover': {
        if (typeof cmd.x === 'number' && typeof cmd.y === 'number') {
          const p = clampPt(cmd.x, cmd.y);
          targetX = p.x;
          targetY = p.y;
          hoverKind = cmd.kind || 'generic';
          hoverRect = cmd.rect || null;
          hoverHopStart = now;
          mode = 'hover';
          modeStart = now;
          modeUntil = now + 3200;
          setPose('hover', 210);
          pendingAction = null;
          showLabel(cmd.label || 'навожу…', 2200);
        }
        break;
      }

      case 'click': {
        const px = typeof cmd.x === 'number' ? cmd.x : x;
        const py = typeof cmd.y === 'number' ? cmd.y : y;
        const p = clampPt(px, py);
        targetX = p.x;
        targetY = p.y;
        clickKind = cmd.kind || 'button';
        clickRect = cmd.rect || null;
        mode = 'click';
        modeStart = now;
        modeUntil = now + 1700;
        pendingAction = { type: 'click', x: p.x, y: p.y, kind: clickKind, rect: clickRect, done: false };
        setPose('hover', 120);
        showLabel(cmd.label || 'кликаю!', 1400);
        break;
      }

      case 'orbit': {
        if (typeof cmd.x === 'number' && typeof cmd.y === 'number') {
          const p = clampPt(cmd.x, cmd.y);
          orbitCenter = {
            x: p.x,
            y: p.y,
            rx: Math.max(46, Math.min(260, Number(cmd.rx) || 72)),
            ry: Math.max(28, Math.min(120, Number(cmd.ry) || 36)),
          };
          orbitAngle = Math.atan2(y - p.y, x - p.x);
        } else {
          orbitCenter = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.48, rx: 140, ry: 90 };
        }
        mode = 'orbit';
        modeStart = now;
        modeUntil = now + (Number(cmd.durationMs) || 3000);
        pendingAction = null;
        setPose('hover', 190);
        showLabel(cmd.label || 'готовлюсь к вводу…', Number(cmd.durationMs) || 2600);
        break;
      }

      case 'type': {
        if (typeof cmd.x === 'number' && typeof cmd.y === 'number') {
          const p = clampPt(cmd.x, cmd.y);
          targetX = p.x;
          targetY = p.y;
        }
        const dur = Math.max(700, Math.min(4500, Number(cmd.durationMs) || 2200));
        typePulseUntil = now + Math.min(dur, 1400);
        typeFinishFlashAt = now + Math.min(dur, 1400);
        mode = 'type';
        modeStart = now;
        modeUntil = now + dur;
        pendingAction = null;
        setPose('text', 180);
        showLabel(cmd.label || 'ввожу ответ…', Math.min(dur + 400, 3200));
        break;
      }

      case 'scroll': {
        const dir = Number(cmd.deltaY) < 0 ? -1 : 1;
        scrollVelY = dir * 16;
        scrollStopAt = now + (Number(cmd.durationMs) || 700);
        mode = 'scroll';
        modeStart = now;
        modeUntil = now + (Number(cmd.durationMs) || 900) + 450;
        pendingAction = null;
        setPose('default', 150);
        showLabel(cmd.label || 'листаю страницу…', 1300);
        break;
      }

      case 'drag': {
        const sx = typeof cmd.fromX === 'number' ? cmd.fromX : x;
        const sy = typeof cmd.fromY === 'number' ? cmd.fromY : y;
        const tx = typeof cmd.toX === 'number' ? cmd.toX : sx + 140;
        const ty = typeof cmd.toY === 'number' ? cmd.toY : sy + 40;
        const s = clampPt(sx, sy);
        const t = clampPt(tx, ty);
        const dur = Math.max(260, Number(cmd.durationMs) || 1400);
        dragStart = s;
        dragTarget = t;
        dragTargetRect = cmd.toRect || null;
        dragProgress = 0;
        dragSpeed = Math.min(4.0, 1000 / Math.max(250, dur * 0.72));
        dragFinishBurstDone = false;
        targetX = t.x;
        targetY = t.y;
        mode = 'drag';
        modeStart = now;
        modeUntil = now + dur + 260;
        pendingAction = null;
        setPose('hover', 150);
        showLabel(cmd.label || 'соединяю…', dur + 450);
        break;
      }

      case 'select': {
        const px = typeof cmd.x === 'number' ? cmd.x : x;
        const py = typeof cmd.y === 'number' ? cmd.y : y;
        const p = clampPt(px, py);
        targetX = p.x;
        targetY = p.y;
        mode = 'select';
        modeStart = now;
        modeUntil = now + 1100;
        pendingAction = null;
        setPose('hover', 140);
        if (cmd.rect && cmd.rect.w > 0 && cmd.rect.h > 0) {
          spawnContourPulse(cmd.rect, true, 0.55);
        }
        spawnRipple(p.x, p.y, 44, 'rgba(255, 224, 102, ');
        if (config.sparkles) {
          for (let i = 0; i < 8; i++) {
            spawnSparkle(p.x + (Math.random() - 0.5) * 20, p.y, {
              angle: Math.PI / 2 + (Math.random() - 0.5) * 1.1,
              speed: 45 + Math.random() * 55,
              gravity: 40,
              color: i % 2 === 0 ? '#ffe066' : '#72efdd',
              size: 3,
            });
          }
        }
        showLabel(cmd.label || 'выбираю…', 1300);
        break;
      }

      case 'capture': {
        captureFlashUntil = now + captureFlashDur;
        mode = 'capture';
        modeStart = now;
        modeUntil = now + 900;
        pendingAction = null;
        setPose('wait', 180);
        spawnStarFlash(x, y, 22);
        if (config.sparkles) {
          for (let i = 0; i < 10; i++) {
            spawnSparkle(x, y, { burst: true, speed: 65 + Math.random() * 65, color: i % 2 === 0 ? '#fff3b0' : '#ffffff' });
          }
        }
        showLabel(cmd.label || 'смотрю картинку…', 1400);
        break;
      }

      case 'error': {
        errorShakeUntil = now + errorShakeDur;
        mode = 'error';
        modeStart = now;
        modeUntil = now + 1150;
        pendingAction = null;
        setPose('default', 120);
        spawnRipple(x, y, 34, 'rgba(255, 107, 107, ');
        if (config.sparkles) {
          for (let i = 0; i < 10; i++) {
            spawnSparkle(x, y, { burst: true, speed: 50 + Math.random() * 55, color: i % 2 === 0 ? '#ff6b6b' : '#ffd6d6', size: 3 });
          }
        }
        showLabel(cmd.label || 'не нашёл…', 1800);
        break;
      }

      case 'search': {
        const target =
          typeof cmd.x === 'number' && typeof cmd.y === 'number'
            ? { ...clampPt(cmd.x, cmd.y), rect: cmd.rect || null }
            : null;
        startSearchWave(x, y, target);
        spawnStarFlash(x, y, 22);
        mode = 'search';
        modeStart = now;
        modeUntil = now + (Number(cmd.durationMs) || 1900);
        pendingAction = null;
        setPose('hover', 180);
        showLabel(cmd.label || 'ищу нужный элемент…', Number(cmd.durationMs) || 1800);
        break;
      }

      case 'searchFound': {
        if (typeof cmd.x === 'number' && typeof cmd.y === 'number') {
          const p = clampPt(cmd.x, cmd.y);
          const tObj = { x: p.x, y: p.y, rect: cmd.rect || null };
          if (searchWave && !searchWave.hit) {
            searchWave.target = tObj;
            // If wave already passed the target, light it up immediately!
            if (searchWave.radius >= Math.hypot(p.x - searchWave.ox, p.y - searchWave.oy)) {
              searchWave.hit = true;
              lightUpSearchTarget(tObj);
            }
          } else {
            lightUpSearchTarget(tObj);
          }
          showLabel(cmd.label || 'нашёл!', 900);
        }
        break;
      }

      case 'wait': {
        mode = 'wait';
        modeStart = now;
        modeUntil = now + (Number(cmd.durationMs) || 8000);
        pendingAction = null;
        setPose('wait', 230);
        showLabel(cmd.label || 'читаю страницу…', (Number(cmd.durationMs) || 7500));
        break;
      }
    }
  }

  function triggerClickImpact(px, py, kind, rect) {
    setPose('click', 90);

    if (kind === 'link') {
      // Short flash + directional sparkle trail
      spawnStarFlash(px, py, 20);
      for (let i = 0; i < 14; i++) {
        spawnSparkle(px, py, {
          angle: -0.55 + (Math.random() - 0.5) * 0.65,
          speed: 75 + Math.random() * 140,
          gravity: 12,
          burst: true,
        });
      }
    } else if (kind === 'toggle' && rect) {
      // Golden pulse around the switch/tab contour
      spawnContourPulse(rect);
      spawnStarFlash(px, py, 16);
      for (let i = 0; i < 10; i++) spawnSparkle(px, py, { burst: true });
    } else {
      // Button / default: golden wave + starburst + 16 sparkles
      spawnRipple(px, py, 40);
      spawnStarFlash(px, py, 18);
      for (let i = 0; i < 16; i++) spawnSparkle(px, py, { burst: true });
    }

    const revertTimer = setTimeout(() => {
      if (mode === 'click') setPose('hover', 180);
    }, 340);
    demoTimers.push(revertTimer);
  }

  function runDemo() {
    clearDemo();
    busyLock = false;
    demoActive = true;
    if (!config.enabled) {
      config.enabled = true;
    }
    applyConfig();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tx = Math.round(vw * 0.34);
    const ty = Math.round(vh * 0.34);
    const mockBtnRect = { x: tx - 64, y: ty - 22, w: 128, h: 44 };
    const steps = [
      [0, () => handleCommand({ action: 'search', x: tx, y: ty, rect: mockBtnRect, label: 'ищу нужный элемент…', durationMs: 2000, force: true })],
      [2050, () => handleCommand({ action: 'hover', x: tx, y: ty, kind: 'button', label: 'навожу…', force: true })],
      [2950, () => handleCommand({ action: 'click', x: tx, y: ty, kind: 'button', label: 'кликаю!', force: true })],
      [4050, () => handleCommand({ action: 'drag', fromX: tx, fromY: ty, toX: vw * 0.62, toY: vh * 0.42, label: 'соединяю…', force: true })],
      [5550, () => handleCommand({ action: 'orbit', x: vw * 0.62, y: vh * 0.42, rx: 95, ry: 40, label: 'готовлюсь к вводу…', durationMs: 900, force: true })],
      [6550, () => handleCommand({ action: 'type', x: vw * 0.62, y: vh * 0.42, label: 'ввожу ответ…', durationMs: 1500, force: true })],
      [8200, () => handleCommand({ action: 'scroll', deltaY: 1, label: 'листаю страницу…', durationMs: 750, force: true })],
      [9400, () => handleCommand({ action: 'wait', label: 'читаю страницу…', durationMs: 1800, force: true })],
      [11300, () => handleCommand({ action: 'idle', force: true })],
      [17500, () => { demoActive = false; applyConfig(); }],
    ];
    for (const [delay, fn] of steps) {
      demoTimers.push(setTimeout(fn, delay));
    }
  }

  // Real page scroll listener (smooth lean + snow trail)
  window.addEventListener(
    'scroll',
    () => {
      if (!config.enabled) return;
      const sy = window.scrollY;
      const dy = sy - lastScrollY;
      lastScrollY = sy;
      if (Math.abs(dy) < 2) return;
      const now = performance.now();
      if (canPreempt('scroll') && config.autoDetect) {
        const dir = dy > 0 ? 1 : -1;
        scrollVelY = Math.max(-18, Math.min(18, dir * 10 + dy * 0.15));
        scrollStopAt = now + 220;
        mode = 'scroll';
        modeUntil = now + 680;
        setPose('default', 130);
        showLabel('листаю страницу…', 750);
      }
    },
    { passive: true }
  );

  // Optional heuristic auto-detect (OFF by default when MCP proxy is active)
  const recentMoves = [];
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!e.isTrusted) return;
      const now = performance.now();
      recentMoves.push({ x: e.clientX, y: e.clientY, t: now });
      while (recentMoves.length > 0 && now - recentMoves[0].t > 320) recentMoves.shift();

      // Playful shy dodge when real user mouse approaches the idle living creature
      if (
        isCursorVisible() &&
        mode === 'idle' &&
        config.pattern === 'living' &&
        config.shyMouse &&
        now - lastDodgeAt > 850
      ) {
        const dx = x - e.clientX;
        const dy = y - e.clientY;
        const dist = Math.hypot(dx, dy);
        if (dist < 58) {
          lastDodgeAt = now;
          const ang = dist > 2 ? Math.atan2(dy, dx) + (Math.random() - 0.5) * 0.7 : Math.random() * Math.PI * 2;
          const hop = 85 + Math.random() * 35;
          const p = clampPt(x + Math.cos(ang) * hop, y + Math.sin(ang) * hop);
          livingQueue = [{ x: p.x, y: p.y, pauseMs: 1100 + Math.random() * 550, perch: true, spark: true, dodge: true }];
          livingCurrent = null;
          livingHoldUntil = 0;
          livingPerched = false;
          if (config.sparkles) {
            for (let i = 0; i < 6; i++) {
              spawnSparkle(x, y, { burst: true, speed: 55 + Math.random() * 55, color: i % 2 === 0 ? '#ffffff' : '#ffe066' });
            }
          }
        }
      }
    },
    true
  );

  function hadUserTrailNear(px, py) {
    if (recentMoves.length < 3) return false;
    let totalDist = 0;
    for (let i = 1; i < recentMoves.length; i++) {
      totalDist += Math.hypot(recentMoves[i].x - recentMoves[i - 1].x, recentMoves[i].y - recentMoves[i - 1].y);
    }
    const last = recentMoves[recentMoves.length - 1];
    return totalDist > 18 && Math.hypot(last.x - px, last.y - py) < 120;
  }

  function detectKind(el) {
    if (!el || !el.tagName) return 'generic';
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute && el.getAttribute('role')) || '';
    const type = (el.getAttribute && el.getAttribute('type')) || '';
    if (tag === 'a' || role === 'link') return 'link';
    if (type === 'checkbox' || type === 'radio' || role === 'switch' || role === 'tab' || role === 'checkbox') return 'toggle';
    if (tag === 'input' || tag === 'textarea' || el.isContentEditable) return 'input';
    if (tag === 'button' || role === 'button') return 'button';
    return 'generic';
  }

  window.addEventListener(
    'click',
    (e) => {
      if (!config.enabled || !config.autoDetect) return;
      const el = e.target;
      if (!el || el === host) return;
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      const cx = e.clientX || (r ? r.left + r.width / 2 : x);
      const cy = e.clientY || (r ? r.top + r.height / 2 : y);
      if (e.isTrusted && hadUserTrailNear(cx, cy)) return;
      handleCommand({
        action: 'click',
        x: cx,
        y: cy,
        kind: detectKind(el),
        rect: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null,
        label: 'кликаю!',
      });
    },
    true
  );

  window.addEventListener(
    'input',
    (e) => {
      if (!config.enabled || !config.autoDetect) return;
      const el = e.target;
      if (!el || !el.getBoundingClientRect) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      if (e.isTrusted && hadUserTrailNear(r.left + r.width / 2, r.top + r.height / 2)) return;
      handleCommand({
        action: 'type',
        x: r.left + Math.min(r.width * 0.5, 160),
        y: r.top + r.height / 2,
        label: 'ввожу ответ…',
      });
    },
    true
  );

  const onDocCmd = (e) => handleCommand(e.detail);
  const onWinMsg = (e) => {
    if (!isAlive()) { dispose(); return; }
    if (e.data && e.data.source === 'ai-tree-cursor') handleCommand(e.data);
  };
  document.addEventListener('ai-cursor-cmd', onDocCmd);
  window.addEventListener('message', onWinMsg);

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearDemo();
    document.removeEventListener('ai-cursor-cmd', onDocCmd);
    window.removeEventListener('message', onWinMsg);
    window.removeEventListener('resize', resizeCanvas);
    if (host.parentNode) host.remove();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'AI_CURSOR_DEMO') {
      runDemo();
      sendResponse({ ok: true });
    } else if (msg.type === 'AI_CURSOR_CMD') {
      handleCommand(msg.cmd);
      sendResponse({ ok: true });
    } else if (msg.type === 'AI_CURSOR_ACTIVE') {
      setAgentActive(Boolean(msg.active));
      sendResponse({ ok: true });
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [k, { newValue }] of Object.entries(changes)) {
      if (k in DEFAULT_CONFIG) config[k] = newValue;
    }
    applyConfig();
  });

  function scanVisiblePageTargets() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const texts = [];
    const media = [];
    const perches = [];

    const inView = (r, minW = 24, minH = 16) =>
      r.width >= minW &&
      r.height >= minH &&
      r.bottom > 24 &&
      r.top < vh - 24 &&
      r.right > 24 &&
      r.left < vw - 24;

    const textEls = document.querySelectorAll('h1, h2, h3, p, [class*="question"], [class*="task"], [class*="text"]');
    for (let i = 0; i < textEls.length && texts.length < 16; i++) {
      const el = textEls[i];
      if (el === host || el.closest('#__ai-tree-cursor-host')) continue;
      const t = (el.innerText || '').trim();
      if (t.length < 16 || t.length > 260) continue;
      const r = el.getBoundingClientRect();
      if (inView(r, 90, 14) && r.height < 180) {
        texts.push({ x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }

    const mediaEls = document.querySelectorAll('img, canvas');
    for (let i = 0; i < mediaEls.length && media.length < 8; i++) {
      const el = mediaEls[i];
      if (el === host || el.closest('#__ai-tree-cursor-host')) continue;
      const r = el.getBoundingClientRect();
      if (inView(r, 85, 75)) {
        media.push({ x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }

    const perchEls = document.querySelectorAll('button:not([disabled]), input, textarea, select, a[href], [role="button"]');
    for (let i = 0; i < perchEls.length && perches.length < 24; i++) {
      const el = perchEls[i];
      if (el === host || el.closest('#__ai-tree-cursor-host')) continue;
      const r = el.getBoundingClientRect();
      if (inView(r, 28, 18) && r.width < vw * 0.85) {
        perches.push({ x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }

    return { texts, media, perches };
  }

  function pickNearestOrRandom(list, anchorX, anchorY) {
    if (!list.length) return null;
    // Prefer elements closer to the anchor (e.g. nextHint or last action) while keeping variety
    const scored = list.map((r) => {
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      return { r, d: Math.hypot(cx - anchorX, cy - anchorY) };
    });
    scored.sort((a, b) => a.d - b.d);
    const pool = scored.slice(0, Math.min(4, scored.length));
    return pool[Math.floor(Math.random() * pool.length)].r;
  }

  function planLivingBehavior(now) {
    const sp = Math.max(0.35, Number(config.speed) || 1);
    const hasFreshHint = nextHint && now - nextHint.ts < 9000;
    const anchorX = hasFreshHint ? nextHint.x : x;
    const anchorY = hasFreshHint ? nextHint.y : y;

    // Right after an action, gravitate playfully near nextHint first!
    if (hasFreshHint && livingLastKind !== 'anticipate') {
      livingLastKind = 'anticipate';
      const r = nextHint.rect;
      const p1 = r
        ? clampPt(r.x + Math.min(r.w - 10, Math.max(12, r.w * (0.25 + Math.random() * 0.5))), r.y - 10)
        : clampPt(nextHint.x + (Math.random() - 0.5) * 44, nextHint.y - 18);
      const p2 = r
        ? clampPt(r.x + r.w + 14, r.y + r.h * 0.35)
        : clampPt(nextHint.x + 36, nextHint.y + 8);
      livingQueue = [
        { x: p1.x, y: p1.y, pauseMs: (900 + Math.random() * 650) / sp, perch: true, spark: true },
        { x: p2.x, y: p2.y, pauseMs: (700 + Math.random() * 550) / sp, perch: true, spark: false },
      ];
      return;
    }

    const { texts, media, perches } = scanVisiblePageTargets();
    const choices = [];
    if (texts.length) choices.push('read', 'read');
    if (media.length) choices.push('inspect', 'inspect');
    if (perches.length) choices.push('perch', 'perch', 'hop');

    const filtered = choices.filter((c) => c !== livingLastKind);
    const kind = (filtered.length ? filtered : choices)[
      Math.floor(Math.random() * (filtered.length ? filtered.length : choices.length))
    ] || 'drift';
    livingLastKind = kind;

    if (kind === 'read') {
      const box = pickNearestOrRandom(texts, anchorX, anchorY);
      if (box) {
        const yLine = box.y + Math.min(box.h * 0.52, 18);
        const startX = box.x + 14;
        const midX = box.x + Math.min(box.w * 0.52, 240);
        const endX = box.x + Math.min(box.w - 14, 460);
        livingQueue = [
          { ...clampPt(startX, yLine), pauseMs: 260 / sp, perch: false, spark: false, bow: 28 },
          { ...clampPt(midX, yLine + 2), pauseMs: 180 / sp, perch: false, spark: false, bow: 6, durScale: 1.35 },
          { ...clampPt(endX, yLine), pauseMs: (950 + Math.random() * 500) / sp, perch: true, spark: true, bow: 6, durScale: 1.35 },
        ];
        return;
      }
    }

    if (kind === 'inspect') {
      const box = pickNearestOrRandom(media, anchorX, anchorY);
      if (box) {
        const pts = [
          clampPt(box.x + 18, box.y + 18),
          clampPt(box.x + box.w - 18, box.y + 22),
          clampPt(box.x + box.w - 18, box.y + box.h - 16),
          clampPt(box.x + 22, box.y + box.h - 16),
        ];
        const start = Math.floor(Math.random() * 2);
        livingQueue = pts.slice(start, start + 3).map((p, idx) => ({
          x: p.x,
          y: p.y,
          pauseMs: (idx === 2 ? 1100 : 380 + Math.random() * 240) / sp,
          perch: idx === 2,
          spark: idx === 2,
          bow: 36,
          durScale: 1.25,
        }));
        return;
      }
    }

    if (kind === 'perch' || kind === 'hop') {
      const b1 = pickNearestOrRandom(perches, anchorX, anchorY);
      if (b1) {
        const p1 = clampPt(b1.x + b1.w - 10, b1.y - 8);
        livingQueue = [{ x: p1.x, y: p1.y, pauseMs: (1700 + Math.random() * 1100) / sp, perch: true, spark: true, bow: 42 }];
        if (kind === 'hop' && perches.length > 1) {
          const b2 = perches[Math.floor(Math.random() * perches.length)];
          if (b2 !== b1) {
            const p2 = clampPt(b2.x + 14, b2.y - 8);
            livingQueue.push({ x: p2.x, y: p2.y, pauseMs: (1400 + Math.random() * 900) / sp, perch: true, spark: false, bow: 44 });
          }
        }
        return;
      }
    }

    // Fallback gentle curved drift near anchor
    const p = clampPt(anchorX + (Math.random() - 0.5) * 180, anchorY + (Math.random() - 0.5) * 130);
    livingQueue = [{ x: p.x, y: p.y, pauseMs: (1300 + Math.random() * 800) / sp, perch: true, spark: false, bow: 38 }];
  }

  function startLivingSegment(seg, now) {
    const sp = Math.max(0.35, Number(config.speed) || 1);
    const dx = seg.x - x;
    const dy = seg.y - y;
    const dist = Math.hypot(dx, dy);
    const durScale = seg.durScale || 1;
    const durMs = seg.dodge
      ? 230
      : Math.max(520, Math.min(1350, (340 + dist * 1.45) * durScale)) / sp;

    // Perpendicular control point for a graceful quadratic Bezier arc
    const nx = dist > 1 ? -dy / dist : 0;
    const ny = dist > 1 ? dx / dist : -1;
    const side = Math.random() < 0.5 ? 1 : -1;
    const bowMag = seg.dodge ? 8 : Math.min(seg.bow ?? 38, Math.max(10, dist * 0.24));
    const ctrl = clampPt((x + seg.x) * 0.5 + nx * bowMag * side, (y + seg.y) * 0.5 + ny * bowMag * side);

    return {
      ...seg,
      sx: x,
      sy: y,
      cx: ctrl.x,
      cy: ctrl.y,
      ex: seg.x,
      ey: seg.y,
      startAt: now,
      durMs,
    };
  }

  function computeLivingTarget(now) {
    if (!livingCurrent) {
      if (livingQueue.length === 0) {
        planLivingBehavior(now);
      }
      const nextSeg = livingQueue.shift() || { x, y, pauseMs: 1100, perch: true, spark: false };
      livingCurrent = startLivingSegment(nextSeg, now);
      livingHoldUntil = 0;
      livingPerched = false;
    }

    const raw = livingCurrent.durMs > 0 ? Math.min(1, (now - livingCurrent.startAt) / livingCurrent.durMs) : 1;
    if (raw < 1) {
      // Smooth cubic ease-in-out for organic glides (crisp ease-out for shy mouse dodge)
      const t = livingCurrent.dodge
        ? 1 - Math.pow(1 - raw, 3)
        : raw < 0.5
          ? 4 * raw * raw * raw
          : 1 - Math.pow(-2 * raw + 2, 3) / 2;
      const omt = 1 - t;
      const gx = omt * omt * livingCurrent.sx + 2 * omt * t * livingCurrent.cx + t * t * livingCurrent.ex;
      const gy = omt * omt * livingCurrent.sy + 2 * omt * t * livingCurrent.cy + t * t * livingCurrent.ey;
      return { x: gx, y: gy, paused: false, dodge: Boolean(livingCurrent.dodge) };
    }

    // Arrived — gently float/sway in place during perch/pause
    if (livingHoldUntil === 0) {
      livingHoldUntil = now + (livingCurrent.pauseMs || 850);
      livingPerched = Boolean(livingCurrent.perch);
      if (livingCurrent.spark && config.sparkles) {
        spawnStarFlash(livingCurrent.ex, livingCurrent.ey, 11);
      }
    }
    const ex = livingCurrent.ex;
    const ey = livingCurrent.ey;
    const swayX = livingPerched ? Math.sin(now * 0.0022) * 3.5 : 0;
    const swayY = livingPerched ? Math.sin(now * 0.0044) * 2.2 : 0;
    if (now >= livingHoldUntil) {
      livingCurrent = null;
      livingHoldUntil = 0;
      livingPerched = false;
    }
    return { x: ex + swayX, y: ey + swayY, paused: livingPerched, dodge: false };
  }

  function computeIdleTarget(now, dt) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const elapsedSec = (now - idleStart) / 1000;
    const sp = Math.max(0.25, Number(config.speed) || 1);

    if (config.pattern === 'living') {
      return computeLivingTarget(now);
    }

    // After 10s idle: brief lively "looking around" pauses
    if (elapsedSec >= 10) {
      if (idlePauseUntil > now) {
        return { x: targetX, y: targetY, paused: true };
      }
      if (now >= idleNextPauseAt) {
        idlePauseUntil = now + 700 + Math.random() * 450;
        idleNextPauseAt = now + 5200 + Math.random() * 3500;
        spawnStarFlash(x, y, 12);
        return { x: targetX, y: targetY, paused: true };
      }
    }

    idleTime += dt * sp;

    let activePattern = config.pattern;
    if (activePattern === 'mixed') {
      // First 5s: calm figure-8s; after 5s alternate with gentle wander
      if (elapsedSec < 5) {
        activePattern = 'lissajous';
      } else {
        if (now >= mixedSwitchAt) {
          mixedPhase = mixedPhase === 'lissajous' ? 'wander' : 'lissajous';
          mixedSwitchAt = now + (4200 + Math.random() * 2400);
          if (mixedPhase === 'wander') wanderNextAt = 0;
        }
        activePattern = mixedPhase;
      }
    }

    if (activePattern === 'corner') {
      return {
        x: vw - 96 + Math.sin(idleTime * 1.4) * 14,
        y: vh - 96 + Math.cos(idleTime * 1.8) * 10,
      };
    }
    if (activePattern === 'orbit') {
      const rx = Math.min(vw * 0.24, 240);
      const ry = Math.min(vh * 0.22, 170);
      return {
        x: vw * 0.5 + Math.cos(idleTime * 0.85) * rx,
        y: vh * 0.48 + Math.sin(idleTime * 0.85) * ry,
      };
    }
    if (activePattern === 'wander') {
      if (now >= wanderNextAt) {
        const margin = 90;
        wanderTarget = {
          x: margin + Math.random() * Math.max(40, vw - margin * 2),
          y: margin + Math.random() * Math.max(40, vh - margin * 2),
        };
        wanderNextAt = now + (900 + Math.random() * 1100) / sp;
      }
      return wanderTarget;
    }
    // Calm Lissajous figure-8 curves
    const rx = Math.min(vw * 0.32, 340);
    const ry = Math.min(vh * 0.24, 190);
    return {
      x: vw * 0.5 + Math.sin(idleTime * 0.62) * rx,
      y: vh * 0.48 + Math.sin(idleTime * 1.24) * ry * 0.72,
    };
  }

  let lastFrame = performance.now();
  function tick(now) {
    if (!isAlive() || !host.isConnected) {
      dispose();
      return;
    }
    requestAnimationFrame(tick);
    if (!isCursorVisible()) {
      lastFrame = now;
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;

    // Auto-return to idle after timed action (unless busyLock)
    if (mode !== 'idle' && !busyLock && modeUntil > 0 && now >= modeUntil) {
      enterIdle(true);
    }

    // Typing completion star flash
    if (typeFinishFlashAt > 0 && now >= typeFinishFlashAt) {
      typeFinishFlashAt = 0;
      const d = getSpriteDimensions('text');
      spawnStarFlash(x, y - Math.round(d.height * 0.42), 16);
      for (let i = 0; i < 8; i++) spawnSparkle(x, y - Math.round(d.height * 0.42), { burst: true, speed: 55 + Math.random() * 60 });
    }

    // Target motion per mode
    let idlePaused = false;
    let idleDodge = false;
    if (mode === 'idle') {
      const pt = computeIdleTarget(now, dt);
      targetX = pt.x;
      targetY = pt.y;
      idlePaused = Boolean(pt.paused);
      idleDodge = Boolean(pt.dodge);
    } else if (mode === 'orbit') {
      const sp = Math.max(0.25, Number(config.speed) || 1);
      orbitAngle += dt * 3.1 * sp;
      targetX = Math.max(16, Math.min(window.innerWidth - 16, orbitCenter.x + Math.cos(orbitAngle) * orbitCenter.rx));
      targetY = Math.max(16, Math.min(window.innerHeight - 16, orbitCenter.y + Math.sin(orbitAngle) * orbitCenter.ry));
    } else if (mode === 'drag' && dragStart && dragTarget) {
      dragProgress = Math.min(1, dragProgress + dt * dragSpeed);
      const e = 1 - Math.pow(1 - dragProgress, 3);
      targetX = dragStart.x + (dragTarget.x - dragStart.x) * e;
      targetY = dragStart.y + (dragTarget.y - dragStart.y) * e;
      dragSway = Math.sin(dragProgress * Math.PI * 2) * 14 * (1 - dragProgress);
      if (dragProgress >= 1 && !dragFinishBurstDone) {
        dragFinishBurstDone = true;
        spawnStarFlash(dragTarget.x, dragTarget.y, 24);
        spawnRipple(dragTarget.x, dragTarget.y, 52, 'rgba(255, 224, 102, ');
        if (dragTargetRect && dragTargetRect.w > 0 && dragTargetRect.h > 0) {
          spawnContourPulse(dragTargetRect, true, 0.55);
        }
        if (config.sparkles) {
          for (let i = 0; i < 14; i++) {
            spawnSparkle(dragTarget.x, dragTarget.y, {
              burst: true,
              speed: 55 + Math.random() * 85,
              color: i % 3 === 0 ? '#72efdd' : '#ffe066',
              size: Math.random() < 0.5 ? 3 : 2,
            });
          }
        }
      }
    } else if (mode === 'scroll') {
      if (now < scrollStopAt) {
        scrollOffsetY += (scrollVelY - scrollOffsetY) * (1 - Math.exp(-10 * dt));
        scrollTrailTimer += dt;
        if (scrollTrailTimer >= 0.045) {
          scrollTrailTimer = 0;
          spawnSparkle(x + (Math.random() - 0.5) * 18, y + (scrollVelY > 0 ? -12 : 12), {
            angle: scrollVelY > 0 ? -Math.PI / 2 : Math.PI / 2,
            speed: 35 + Math.random() * 45,
            gravity: 0,
            color: '#ffffff',
            size: Math.random() < 0.5 ? 3 : 2,
          });
        }
      } else {
        scrollOffsetY *= Math.exp(-7 * dt);
      }
    } else {
      scrollOffsetY *= Math.exp(-10 * dt);
    }

    // Spring-follow cursor position: smooth Bezier glides in living idle, crisp machine snaps on actions!
    const sp = Math.max(0.25, Number(config.speed) || 1);
    const followRate =
      mode === 'idle'
        ? config.pattern === 'living'
          ? (idleDodge ? 18 : 9.5)
          : (config.pattern === 'wander' || (config.pattern === 'mixed' && mixedPhase === 'wander') ? 3.8 : 6.0) * Math.min(sp, 1.8)
        : mode === 'orbit'
          ? 7.8
          : mode === 'type'
            ? 9.5
            : mode === 'drag'
              ? 16
              : mode === 'click'
                ? 20
                : 12;

    const k = 1 - Math.exp(-followRate * dt);
    const prevX = x;
    const prevY = y;
    x += (targetX - x) * k;
    y += (targetY - y) * k;
    vx = (x - prevX) / dt;
    vy = (y - prevY) / dt;

    // Fire pending click impact when arriving at target
    if (pendingAction && pendingAction.type === 'click' && !pendingAction.done) {
      if (Math.hypot(pendingAction.x - x, pendingAction.y - y) < 12) {
        pendingAction.done = true;
        triggerClickImpact(pendingAction.x, pendingAction.y, pendingAction.kind, pendingAction.rect);
      }
    }

    // Adaptive sparkle density
    const idleElapsed = (now - idleStart) / 1000;
    const speedMag = Math.hypot(vx, vy);
    const baseSparkleRate = mode === 'wait'
      ? 14
      : mode === 'idle'
        ? (idleElapsed >= 5 ? 16 : 8) + (idlePaused ? 5 : 0)
        : mode === 'drag'
          ? 20
          : Math.min(28, speedMag * 0.06);

    if (config.sparkles && (speedMag > 28 || mode === 'wait' || idlePaused || mode === 'drag')) {
      sparkleAccum += dt * baseSparkleRate;
      while (sparkleAccum >= 1) {
        sparkleAccum -= 1;
        const spread = mode === 'wait' || idlePaused ? 18 : 6;
        spawnSparkle(
          x + (Math.random() - 0.5) * spread,
          y + (Math.random() - 0.5) * spread
        );
      }
    }

    // Render canvas FX
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    // Drag golden curved magic thread + snapping halo on target
    if (mode === 'drag' && dragStart && dragTarget) {
      const mx = (dragStart.x + x) / 2;
      const my = (dragStart.y + y) / 2 + dragSway;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(mx, my, dragStart.x, dragStart.y);
      ctx.strokeStyle = 'rgba(255, 224, 102, 0.85)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (dragTargetRect && dragTargetRect.w > 0 && dragTargetRect.h > 0 && !dragFinishBurstDone) {
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.015);
        ctx.strokeStyle = `rgba(114, 239, 221, ${(0.35 + pulse * 0.5).toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.strokeRect(
          Math.round(dragTargetRect.x - 4),
          Math.round(dragTargetRect.y - 4),
          Math.round(dragTargetRect.w + 8),
          Math.round(dragTargetRect.h + 8)
        );
      }
      ctx.restore();
    }

    // Camera shutter corner brackets after screenshot capture
    if (now < captureFlashUntil) {
      const p = 1 - (captureFlashUntil - now) / captureFlashDur;
      const a = Math.sin(p * Math.PI) * 0.9;
      const m = 18;
      const len = 34;
      const W = window.innerWidth;
      const H = window.innerHeight;
      ctx.save();
      ctx.fillStyle = `rgba(255, 248, 220, ${(a * 0.14).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = `rgba(255, 224, 102, ${a.toFixed(3)})`;
      ctx.lineWidth = 4;
      // Top-left
      ctx.beginPath(); ctx.moveTo(m, m + len); ctx.lineTo(m, m); ctx.lineTo(m + len, m); ctx.stroke();
      // Top-right
      ctx.beginPath(); ctx.moveTo(W - m - len, m); ctx.lineTo(W - m, m); ctx.lineTo(W - m, m + len); ctx.stroke();
      // Bottom-left
      ctx.beginPath(); ctx.moveTo(m, H - m - len); ctx.lineTo(m, H - m); ctx.lineTo(m + len, H - m); ctx.stroke();
      // Bottom-right
      ctx.beginPath(); ctx.moveTo(W - m - len, H - m); ctx.lineTo(W - m, H - m); ctx.lineTo(W - m, H - m - len); ctx.stroke();
      ctx.restore();
    }

    // Single powerful sonar search wave lighting up the target element
    if (searchWave) {
      searchWave.radius += searchWave.speed * dt;
      const w = searchWave;
      const progress = Math.min(1, w.radius / w.maxRadius);
      const fade = Math.pow(1 - progress, 0.75);

      ctx.save();
      // Subtle cool-gold glow band just behind the crest
      const innerR = Math.max(0, w.radius - 46);
      const grad = ctx.createRadialGradient(w.ox, w.oy, innerR, w.ox, w.oy, w.radius);
      grad.addColorStop(0, 'rgba(114, 239, 221, 0)');
      grad.addColorStop(0.65, `rgba(114, 239, 221, ${(fade * 0.14).toFixed(3)})`);
      grad.addColorStop(1, `rgba(255, 224, 102, ${(fade * 0.28).toFixed(3)})`);
      ctx.beginPath();
      ctx.arc(w.ox, w.oy, w.radius, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();

      // Main crisp outer golden ring
      ctx.beginPath();
      ctx.arc(w.ox, w.oy, w.radius, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 224, 102, ${(fade * 0.95).toFixed(3)})`;
      ctx.lineWidth = Math.max(2, 5 * fade);
      ctx.stroke();

      // Secondary inner icy-cyan dashed echo ring
      if (w.radius > 16) {
        ctx.beginPath();
        ctx.arc(w.ox, w.oy, w.radius - 12, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(114, 239, 221, ${(fade * 0.65).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.stroke();
      }
      ctx.restore();

      // Light up target element the exact moment the wave sweeps across it
      if (w.target && !w.hit) {
        const dist = Math.hypot(w.target.x - w.ox, w.target.y - w.oy);
        if (w.radius >= dist) {
          w.hit = true;
          lightUpSearchTarget(w.target);
          showLabel('нашёл!', 900);
        }
      }

      if (w.radius >= w.maxRadius) {
        searchWave = null;
      }
    }

    // Ripples
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      r.life += dt;
      if (r.life >= r.maxLife) { ripples.splice(i, 1); continue; }
      const p = r.life / r.maxLife;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 6 + p * r.maxR, 0, Math.PI * 2);
      ctx.strokeStyle = `${r.color}${(1 - p) * 0.85})`;
      ctx.lineWidth = 3 * (1 - p * 0.5);
      ctx.stroke();
    }

    // Contour pulse (toggle click & sonar search target highlight)
    for (let i = contourPulses.length - 1; i >= 0; i--) {
      const c = contourPulses[i];
      c.life += dt;
      if (c.life >= c.maxLife) { contourPulses.splice(i, 1); continue; }
      const p = c.life / c.maxLife;
      const pad = c.fill ? p * 12 : p * 8;
      if (c.fill) {
        ctx.fillStyle = `rgba(255, 224, 102, ${(1 - p) * 0.24})`;
        ctx.fillRect(Math.round(c.x - 2), Math.round(c.y - 2), Math.round(c.w + 4), Math.round(c.h + 4));
      }
      ctx.strokeStyle = c.fill
        ? `rgba(114, 239, 221, ${(1 - p) * 0.95})`
        : `rgba(255, 224, 102, ${(1 - p) * 0.9})`;
      ctx.lineWidth = c.fill ? 3 : 2;
      ctx.strokeRect(
        Math.round(c.x - pad),
        Math.round(c.y - pad),
        Math.round(c.w + pad * 2),
        Math.round(c.h + pad * 2)
      );
    }

    // Crisp pixel starburst flashes
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i];
      f.life += dt;
      if (f.life >= f.maxLife) { flashes.splice(i, 1); continue; }
      const p = f.life / f.maxLife;
      const r = Math.round(f.radius * (0.4 + p * 0.9));
      const a = 1 - p;
      ctx.fillStyle = `rgba(255, 243, 176, ${a})`;
      ctx.fillRect(Math.round(f.x - r), Math.round(f.y - 1), r * 2, 2);
      ctx.fillRect(Math.round(f.x - 1), Math.round(f.y - r), 2, r * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${a})`;
      ctx.fillRect(Math.round(f.x - 2), Math.round(f.y - 2), 4, 4);
    }

    // Pixel sparkles / snow
    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) { particles.splice(i, 1); continue; }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= 0.96;
      pt.vy *= 0.96;
      ctx.globalAlpha = 1 - pt.life / pt.maxLife;
      ctx.fillStyle = pt.color;
      ctx.fillRect(Math.round(pt.x), Math.round(pt.y), pt.size, pt.size);
    }
    ctx.globalAlpha = 1;

    // Element-aware hover micro-gestures + living breathing bob + gentle error shake (integer pixel snapped!)
    let extraX = 0;
    let extraY = Math.round(scrollOffsetY);
    if (now < errorShakeUntil) {
      const p = (errorShakeUntil - now) / errorShakeDur;
      extraX += Math.round(Math.sin(now * 0.065) * 6 * p);
    } else if (mode === 'hover') {
      const ht = now - hoverHopStart;
      if (hoverKind === 'button' && ht < 380) {
        extraY -= Math.round(Math.sin((ht / 380) * Math.PI) * 5);
      } else if (hoverKind === 'link' && ht < 320) {
        extraX -= Math.round(Math.sin((ht / 320) * Math.PI) * 3);
        extraY -= Math.round(Math.sin((ht / 320) * Math.PI) * 3);
      }
    } else if (mode === 'idle' && idlePaused) {
      extraY += Math.round(Math.sin(now * 0.005) * 1.6);
      if (now >= idleBlinkAt) {
        idleBlinkAt = now + 2800 + Math.random() * 2400;
        if (config.sparkles) spawnSparkle(x, y - 6, { burst: true, speed: 30, color: '#fff3b0', size: 2 });
      }
    }

    cursorWrap.style.transform = `translate3d(${Math.round(x + extraX)}px, ${Math.round(y + extraY)}px, 0)`;

    // Smooth dual-layer crossfade
    const t = Math.min(1, (now - poseTransitionStart) / poseTransitionMs);
    const front = activeLayer === 'A' ? imgA : imgB;
    const back = activeLayer === 'A' ? imgB : imgA;
    front.style.opacity = t.toFixed(2);
    back.style.opacity = (1 - t).toFixed(2);

    // Subtle glow filter for input hover & rhythmic typing pulse
    let glowFilter = 'drop-shadow(0 2px 5px rgba(0, 0, 0, 0.32))';
    if (mode === 'hover' && hoverKind === 'input') {
      const g = 0.45 + 0.35 * Math.sin(now * 0.008);
      glowFilter = `brightness(1.1) drop-shadow(0 0 6px rgba(255, 214, 102, ${g.toFixed(2)}))`;
    } else if (mode === 'type' && now < typePulseUntil) {
      typePulsePhase += dt * 16;
      const g = 0.35 + 0.45 * Math.abs(Math.sin(typePulsePhase));
      glowFilter = `brightness(${(1 + g * 0.16).toFixed(2)}) drop-shadow(0 0 6px rgba(255, 214, 102, ${g.toFixed(2)}))`;
    } else if (mode === 'hover') {
      glowFilter = 'brightness(1.06) drop-shadow(0 2px 5px rgba(0, 0, 0, 0.32))';
    }
    front.style.filter = glowFilter;

    // Spin wreath during wait mode; smooth velocity lean on movement
    if (currentPose === 'wait') {
      spinAngle = (spinAngle + dt * 120) % 360;
      currentTilt = 0;
      front.style.transform = `rotate(${Math.round(spinAngle / 15) * 15}deg)`;
    } else if (currentPose === 'default' || currentPose === 'hover') {
      spinAngle = 0;
      const targetTilt = Math.max(-9, Math.min(9, vx * 0.018));
      currentTilt += (targetTilt - currentTilt) * (1 - Math.exp(-8 * dt));
      const deg = Math.round(currentTilt);
      front.style.transform = deg !== 0 ? `rotate(${deg}deg)` : 'none';
    } else {
      spinAngle = 0;
      currentTilt = 0;
      front.style.transform = 'none';
    }
    back.style.transform = prevPose === 'wait' ? `rotate(${Math.round(spinAngle / 15) * 15}deg)` : 'none';

    // Status pill
    if (config.showLabel && labelText && now < labelUntil) {
      labelEl.textContent = labelText;
      labelEl.classList.add('visible');
      const lx = Math.min(window.innerWidth - 150, Math.round(x + 24));
      const ly = Math.max(10, Math.round(y + 18));
      labelEl.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;
    } else {
      labelEl.classList.remove('visible');
    }
  }

  chrome.storage.local.get(DEFAULT_CONFIG, (saved) => {
    config = { ...DEFAULT_CONFIG, ...saved };
    mountHost();
    resizeCanvas();
    applyConfig();
    injectPageBridge();
    window.addEventListener('resize', resizeCanvas);
    requestAnimationFrame(tick);
    // Ask background if this tab is already the active agent tab (e.g. after mid-task reload)
    try {
      chrome.runtime.sendMessage({ type: 'AI_CURSOR_TAB_STATE' }, (res) => {
        if (!chrome.runtime.lastError && res && res.active) {
          setAgentActive(true);
        }
      });
    } catch (_) {}
  });
})();
