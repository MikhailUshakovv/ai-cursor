(() => {
  if (window.__aiCcsAgentLoaded) return;
  window.__aiCcsAgentLoaded = true;

  const refMap = new Map();
  const promotedOptionSet = new WeakSet();
  let refCounter = 0;
  let agentRhythm = 'alive'; // 'alive' (0.5s orbit) | 'fast'

  try {
    chrome.storage.local.get({ rhythm: 'alive' }, (cfg) => {
      if (cfg && cfg.rhythm) agentRhythm = cfg.rhythm;
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.rhythm && changes.rhythm.newValue) {
        agentRhythm = changes.rhythm.newValue;
      }
    });
  } catch (_) {}

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function defaultTimings(inBatch = false) {
    if (agentRhythm === 'fast') {
      return { orbitMs: 0, hoverLeadMs: 0, typeLeadMs: 55, charDelayMs: 0, clickDelayMs: 80, hoverDelayMs: 65 };
    }
    return inBatch
      ? { orbitMs: 560, hoverLeadMs: 180, typeLeadMs: 220, charDelayMs: 48, clickDelayMs: 190, hoverDelayMs: 130 }
      : { orbitMs: 620, hoverLeadMs: 240, typeLeadMs: 280, charDelayMs: 65, clickDelayMs: 240, hoverDelayMs: 180 };
  }

  function findNextLikelyTarget(currentEl, action) {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const inView = (el) => {
      if (!el || el === currentEl || !isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      return r.bottom > 10 && r.top < vh - 10 && r.right > 10 && r.left < vw - 10;
    };

    if (action === 'fill') {
      const fields = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([disabled]), textarea:not([disabled])'));
      const curIdx = fields.indexOf(currentEl);
      const ordered = curIdx >= 0 ? [...fields.slice(curIdx + 1), ...fields.slice(0, curIdx)] : fields;
      const nextEmpty = ordered.find((f) => inView(f) && !String(f.value || '').trim());
      if (nextEmpty) {
        const r = getRectObj(nextEmpty);
        return { x: r.cx, y: r.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h } };
      }
    }

    const buttons = Array.from(document.querySelectorAll('button:not([disabled]), [role="button"]')).filter(inView);
    const submitRe = /(ответить|сохранить|отправить|изменить ответ|далее|следующ|проверить|завершить|submit|next)/i;
    const bestBtn = buttons.find((b) => submitRe.test(b.innerText || b.getAttribute('aria-label') || ''));
    if (bestBtn) {
      const r = getRectObj(bestBtn);
      return { x: r.cx, y: r.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h } };
    }
    return null;
  }

  function emitNextHint(currentEl, action, explicitHint = null) {
    const hint = explicitHint || findNextLikelyTarget(currentEl, action);
    if (hint) cursorCmd('nextHint', hint);
  }

  function cursorCmd(action, detail = {}) {
    document.dispatchEvent(
      new CustomEvent('ai-cursor-cmd', {
        detail: { action, ...detail },
      })
    );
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

  function cleanText(s, max = 90) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  }

  function isInsideCursorHost(el) {
    if (!el) return false;
    if (el.id === '__ai-tree-cursor-host') return true;
    let cur = el;
    while (cur) {
      if (cur.id === '__ai-tree-cursor-host') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1 || isInsideCursorHost(el)) return false;
    if (el.hidden) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function getRectObj(el) {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
      cx: Math.round(r.left + r.width / 2),
      cy: Math.round(r.top + r.height / 2),
    };
  }

  function assignRef(el) {
    const ref = `e${++refCounter}`;
    refMap.set(ref, el);
    return ref;
  }

  function isInteractive(el) {
    const tag = el.tagName.toLowerCase();
    if (['button', 'input', 'textarea', 'select', 'option', 'summary'].includes(tag)) return true;
    if (tag === 'a' && (el.hasAttribute('href') || el.getAttribute('role') === 'button')) return true;
    if (el.isContentEditable) return true;
    if (el.getAttribute('draggable') === 'true') return true;
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'option', 'textbox', 'combobox', 'slider', 'menuitem'].includes(role)) {
      return true;
    }
    if (el.hasAttribute('onclick')) return true;
    const tabIdx = el.getAttribute('tabindex');
    if (tabIdx !== null && Number(tabIdx) >= 0) return true;
    if (tag === 'svg' || tag === 'canvas' || tag === 'img') {
      const style = window.getComputedStyle(el);
      if (style.cursor === 'pointer') return true;
    }
    return false;
  }

  function labelForElement(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return cleanText(aria, 80);
    const title = el.getAttribute('title');
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl && lbl.innerText) return cleanText(lbl.innerText, 80);
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') return cleanText(el.getAttribute('alt') || title || '', 80);
    if (tag === 'svg') {
      let cur = el.parentElement;
      for (let depth = 0; depth < 3 && cur && cur !== document.body; depth += 1) {
        const cr = cur.getBoundingClientRect();
        if (cr.height > 240) break;
        const t = cleanText(cur.innerText || '', 80);
        if (t) return t;
        cur = cur.parentElement;
      }
      return cleanText(title || '', 70);
    }
    if (tag === 'input' || tag === 'textarea') {
      const placeholder = el.getAttribute('placeholder');
      return cleanText(placeholder || title || el.getAttribute('name') || '', 60);
    }
    return cleanText(el.innerText || el.textContent || title || '', 80);
  }

  function resolveElement(ref) {
    if (!ref || typeof ref !== 'string') return null;
    const el = refMap.get(ref) || null;
    if (!el || !el.isConnected) return null;
    return el;
  }

  function isOccludedByOverlay(el, cx, cy) {
    if (!el || cx < 0 || cy < 0 || cx >= window.innerWidth || cy >= window.innerHeight) return true;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || isInsideCursorHost(hit)) return false;
    return hit !== el && !el.contains(hit) && !hit.contains(el);
  }

  function resolvePoint(ref, x, y, scrollInto = true, forceCenter = false) {
    if (ref) {
      const el = resolveElement(ref);
      if (!el) return { error: `Element ref "${ref}" not found or detached. Take a fresh ccs_snapshot.` };
      if (scrollInto) {
        const r0 = el.getBoundingClientRect();
        const padTop = 52;
        const padBottom = 64;
        const outOfView =
          r0.bottom < padTop ||
          r0.top > window.innerHeight - padBottom ||
          r0.right < 0 ||
          r0.left > window.innerWidth;
        const cx0 = r0.left + r0.width / 2;
        const cy0 = r0.top + r0.height / 2;
        if (forceCenter || outOfView || isOccludedByOverlay(el, cx0, cy0)) {
          el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        }
      }
      const r = getRectObj(el);
      if (promotedOptionSet.has(el) && r.w > 220) {
        const innerLabel = el.querySelector('label');
        if (innerLabel && isVisible(innerLabel)) {
          const lr = getRectObj(innerLabel);
          if (lr.w > 0 && lr.w < r.w * 0.92) {
            return { el: innerLabel, x: Math.round(lr.x + Math.min(lr.w / 2, 80)), y: lr.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, kind: 'toggle' };
          }
        }
        const innerSvg = el.querySelector('svg');
        const sr = innerSvg && isVisible(innerSvg) ? getRectObj(innerSvg) : null;
        const clickX = sr ? Math.min(r.x + r.w - 16, sr.x + sr.w + 36) : Math.round(r.x + Math.min(r.w * 0.25, 110));
        const clickY = sr ? sr.cy : r.cy;
        const hit = document.elementFromPoint(clickX, clickY);
        const targetEl = hit && !isInsideCursorHost(hit) && el.contains(hit) ? hit : el;
        return { el: targetEl, x: clickX, y: clickY, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, kind: 'toggle' };
      }
      return { el, x: r.cx, y: r.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, kind: detectKind(el) };
    }
    if (typeof x === 'number' && typeof y === 'number') {
      const el = document.elementFromPoint(x, y);
      const safeEl = el && !isInsideCursorHost(el) ? el : null;
      return {
        el: safeEl,
        x: Math.round(x),
        y: Math.round(y),
        rect: safeEl ? (() => { const r = getRectObj(safeEl); return { x: r.x, y: r.y, w: r.w, h: r.h }; })() : null,
        kind: safeEl ? detectKind(safeEl) : 'generic',
      };
    }
    return { error: 'Provide either ref or both x and y coordinates.' };
  }

  function hasOverlappingSvgs(container) {
    const svgs = container.querySelectorAll('svg');
    if (svgs.length !== 2) return false;
    const r0 = svgs[0].getBoundingClientRect();
    const r1 = svgs[1].getBoundingClientRect();
    return (
      Math.abs(r0.left - r1.left) <= 6 &&
      Math.abs(r0.top - r1.top) <= 6 &&
      r0.width >= 10 &&
      r0.width <= 44
    );
  }

  function promoteSvgOption(svgEl) {
    const sr = svgEl.getBoundingClientRect();
    if (sr.width < 12 || sr.width > 48 || sr.height < 12 || sr.height > 48) return null;
    if (svgEl.closest('button, a, [role="button"], [role="tab"]')) return null;

    let cur = svgEl.parentElement;
    let best = null;
    for (let depth = 0; depth < 4 && cur && cur !== document.body && cur !== document.documentElement; depth += 1) {
      const cTag = cur.tagName.toLowerCase();
      if (cur.querySelector('a, button, select, textarea')) break;
      const r = cur.getBoundingClientRect();
      if (r.width > window.innerWidth * 0.92 || r.height > 260) break;
      const inputs = cur.querySelectorAll('input[type="radio"], input[type="checkbox"]');
      if (inputs.length > 1) break;
      const svgs = cur.querySelectorAll('svg');
      if (svgs.length > 2 || (svgs.length === 2 && !hasOverlappingSvgs(cur))) break;

      const txt = cleanText(cur.innerText || '', 120);
      const isLabel = cTag === 'label';
      const isPtr = window.getComputedStyle(cur).cursor === 'pointer';
      if (txt && (isLabel || isPtr || inputs.length === 1)) {
        best = cur;
        if (isLabel) return cur;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function formatInteractive(el, kindOverride = null) {
    const ref = assignRef(el);
    const tag = el.tagName.toLowerCase();
    const r = getRectObj(el);
    const kind = kindOverride || (tag === 'input' ? `input[${el.getAttribute('type') || 'text'}]` : tag);
    const role = el.getAttribute('role');
    const rolePart = role ? ` role=${role}` : '';
    const dragPart = el.getAttribute('draggable') === 'true' ? ' [drag]' : '';
    const disabledPart = el.disabled ? ' [disabled]' : '';
    const innerChecked =
      el.checked === true ||
      el.getAttribute('aria-checked') === 'true' ||
      (kindOverride === 'option' &&
        (Boolean(el.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked')) ||
          hasOverlappingSvgs(el)));
    const checkedPart = innerChecked ? ' [checked]' : '';
    const lbl = labelForElement(el);
    let extra = '';

    if (tag === 'input' || tag === 'textarea') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t !== 'password' && t !== 'checkbox' && t !== 'radio' && el.value) {
        extra = ` val="${cleanText(el.value, 50)}"`;
      }
    } else if (tag === 'select') {
      const opts = Array.from(el.options || []).slice(0, 12).map((o) => {
        const mark = o.selected ? '*' : '';
        return `${mark}${cleanText(o.text || o.value, 28)}`;
      });
      extra = ` options=[${opts.join(' | ')}]${el.options.length > 12 ? `(+${el.options.length - 12})` : ''}`;
    } else if (tag === 'a' && el.getAttribute('href')) {
      extra = ` -> ${cleanText(el.getAttribute('href'), 60)}`;
    }

    const pos = `(${r.cx},${r.cy} ${r.w}x${r.h})`;
    const vis = r.y + r.h < 0 || r.y > window.innerHeight ? ' [off]' : '';
    return `[${ref}] ${kind}${rolePart}${dragPart}${disabledPart}${checkedPart}${lbl ? ` "${lbl}"` : ''}${extra} ${pos}${vis}`;
  }

  function collectSnapshot(opts = {}) {
    refMap.clear();
    refCounter = 0;

    const maxChars = Math.max(800, Math.min(20000, Number(opts.maxChars) || 4000));
    const onlyInteractive = Boolean(opts.onlyInteractive);
    const includeImages = opts.includeImages !== false;
    let root = document.body || document.documentElement;
    if (opts.scope) {
      try {
        const scoped = document.querySelector(opts.scope);
        if (scoped) root = scoped;
      } catch (_) {
        return { ok: false, error: `Invalid scope selector: ${opts.scope}` };
      }
    }

    const header = [
      `TITLE: ${cleanText(document.title, 120)}`,
      `URL: ${location.href}`,
      `VIEWPORT: ${window.innerWidth}x${window.innerHeight} SCROLL: ${Math.round(window.scrollY)}/${Math.max(document.documentElement.scrollHeight, window.innerHeight)}`,
    ];

    const interactives = [];
    const media = [];
    const seenEl = new Set();

    const candidates = root.querySelectorAll(
      'a, button, input, textarea, select, summary, [role], [contenteditable="true"], [contenteditable=""], [draggable="true"], [onclick], [tabindex], img, canvas, svg'
    );

    for (const el of candidates) {
      if (interactives.length >= 160 && media.length >= 40) break;
      if (!isVisible(el) || seenEl.has(el)) continue;
      const tag = el.tagName.toLowerCase();

      if (isInteractive(el)) {
        // Avoid duplicating inner elements inside simple buttons/links if huge
        if (tag === 'option') continue;
        if (tag === 'svg') {
          const promoted = promoteSvgOption(el);
          if (promoted) {
            seenEl.add(el);
            promotedOptionSet.add(promoted);
            if (!seenEl.has(promoted)) {
              seenEl.add(promoted);
              interactives.push(formatInteractive(promoted, 'option'));
            }
            continue;
          }
        }
        seenEl.add(el);
        interactives.push(formatInteractive(el));
        continue;
      }

      if (includeImages && (tag === 'img' || tag === 'canvas' || tag === 'svg') && media.length < 40) {
        const r = getRectObj(el);
        if (r.w < 40 || r.h < 40) continue;
        if (r.y + r.h < -window.innerHeight || r.y > window.innerHeight * 2) continue;
        seenEl.add(el);
        if (tag === 'img') {
          const alt = cleanText(el.getAttribute('alt') || el.getAttribute('title') || '', 60);
          const rawSrc = el.getAttribute('src') || '';
          const srcInfo = rawSrc.startsWith('data:')
            ? `data:(${rawSrc.slice(5, 25)}…)`
            : cleanText(rawSrc, 60);
          media.push(`img${alt ? ` "${alt}"` : ''} src=${srcInfo} (${r.cx},${r.cy} ${r.w}x${r.h})`);
        } else {
          media.push(`${tag} (${r.cx},${r.cy} ${r.w}x${r.h})`);
        }
      }
    }

    // Detect custom clickable dropdown triggers / option rows (div/li/label with cursor:pointer and no interactive children)
    if (interactives.length < 150) {
      let customCount = 0;
      const customEls = root.querySelectorAll('div, li, label');
      for (const el of customEls) {
        if (interactives.length >= 160 || customCount >= 35) break;
        if (seenEl.has(el) || !isVisible(el)) continue;
        if (el.closest('a, button, select, [role="button"], [role="option"]')) continue;
        const r = getRectObj(el);
        if (r.w < 24 || r.h < 18 || r.h > 220 || r.w > window.innerWidth * 0.9) continue;
        const st = window.getComputedStyle(el);
        if (st.cursor !== 'pointer') continue;
        if (el.querySelector('a, button, textarea, select')) continue;
        const hasTextInput = Array.from(el.querySelectorAll('input')).some(
          (inp) => !['radio', 'checkbox', 'hidden'].includes((inp.getAttribute('type') || 'text').toLowerCase())
        );
        if (hasTextInput) continue;
        const txt = cleanText(el.innerText || '', 70);
        const hasSvg = el.querySelector('svg') !== null;
        if (!txt && !hasSvg) continue;
        // Skip wrapper if a direct child already has cursor:pointer and same content
        const childPtr = Array.from(el.children).some((c) => {
          const cs = window.getComputedStyle(c);
          return cs.cursor === 'pointer' && cleanText(c.innerText || '', 70) === txt && c.tagName.toLowerCase() !== 'svg';
        });
        if (childPtr) continue;
        seenEl.add(el);
        customCount += 1;
        const ref = assignRef(el);
        const vis = r.y + r.h < 0 || r.y > window.innerHeight ? ' [off]' : '';
        interactives.push(`[${ref}] item${txt ? ` "${txt}"` : ' [dropdown]'} (${r.cx},${r.cy} ${r.w}x${r.h})${vis}`);
      }
    }

    // Detect empty dashed drop-zone slots (common in fill-the-code / drag exercises like МЭШ)
    if (interactives.length < 155) {
      let slotCount = 0;
      const slotEls = root.querySelectorAll('div, span');
      for (const el of slotEls) {
        if (interactives.length >= 165 || slotCount >= 24) break;
        if (seenEl.has(el) || !isVisible(el)) continue;
        const r = getRectObj(el);
        if (r.w < 34 || r.w > 460 || r.h < 18 || r.h > 90) continue;
        const st = window.getComputedStyle(el);
        if (st.borderTopStyle !== 'dashed' && st.borderBottomStyle !== 'dashed') continue;
        if ((el.innerText || '').trim().length > 0) continue;
        seenEl.add(el);
        slotCount += 1;
        const ref = assignRef(el);
        const parentTxt = el.parentElement ? cleanText(el.parentElement.innerText || '', 45) : '';
        const vis = r.y + r.h < 0 || r.y > window.innerHeight ? ' [off]' : '';
        interactives.push(`[${ref}] slot${parentTxt ? ` "${parentTxt}"` : ''} (${r.cx},${r.cy} ${r.w}x${r.h})${vis}`);
      }
    }

    // Detect small round connector dots (common in matching exercises like МЭШ)
    const hasCanvas = root.querySelector('canvas') !== null;
    if (hasCanvas && interactives.length < 150) {
      const dots = root.querySelectorAll('div, span');
      for (const el of dots) {
        if (interactives.length >= 160) break;
        if (seenEl.has(el) || !isVisible(el)) continue;
        const r = getRectObj(el);
        if (r.w < 8 || r.w > 34 || r.h < 8 || r.h > 34 || Math.abs(r.w - r.h) > 6) continue;
        if (el.children.length > 0 || (el.textContent || '').trim().length > 0) continue;
        const st = window.getComputedStyle(el);
        const br = parseFloat(st.borderTopLeftRadius) || 0;
        const isRound = br >= r.w * 0.42 || st.borderTopLeftRadius.includes('%');
        const hasBorder = (parseFloat(st.borderTopWidth) || 0) >= 1;
        const isPointer = ['pointer', 'grab', 'crosshair', 'move'].includes(st.cursor);
        if ((isRound && hasBorder) || isPointer) {
          seenEl.add(el);
          const ref = assignRef(el);
          let nearTxt = '';
          let cur = el.parentElement;
          for (let depth = 0; depth < 3 && cur && cur !== document.body; depth += 1) {
            const cr = cur.getBoundingClientRect();
            if (cr.height > 220 || cr.width > window.innerWidth * 0.65) break;
            const t = cleanText(cur.innerText || '', 55);
            if (t) {
              nearTxt = t;
              break;
            }
            cur = cur.parentElement;
          }
          const conn = r.w >= 21 && r.h >= 21 && r.w <= 30 ? ' [connected]' : '';
          interactives.push(`[${ref}] dot${conn}${nearTxt ? ` "${nearTxt}"` : ''} (${r.cx},${r.cy} ${r.w}x${r.h})`);
        }
      }
    }

    const parts = [header.join('\n')];
    if (interactives.length) {
      parts.push(`\nINTERACTIVE (${interactives.length}):\n${interactives.join('\n')}`);
    } else {
      parts.push('\nINTERACTIVE: (none)');
    }

    if (includeImages && media.length) {
      parts.push(`\nMEDIA (${media.length}):\n${media.join('\n')}`);
    }

    let text = parts.join('\n');
    if (!onlyInteractive && text.length < maxChars) {
      const remaining = Math.max(0, maxChars - text.length - 16);
      if (remaining > 80) {
        const rawText = (root.innerText || '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+/g, ' ').trim();
        if (rawText) {
          const clipped = rawText.length > remaining ? `${rawText.slice(0, remaining)}…` : rawText;
          text += `\n\nTEXT:\n${clipped}`;
        }
      }
    } else if (text.length > maxChars) {
      text = `${text.slice(0, maxChars - 1)}…`;
    }

    return { ok: true, snapshot: text, refs: refCounter };
  }

  function makeMouseOpts(x, y, extra = {}) {
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      ...extra,
    };
  }

  function makePointerOpts(x, y, extra = {}) {
    return {
      ...makeMouseOpts(x, y, extra),
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    };
  }

  function dispatchPointerMouse(el, type, x, y, extra = {}) {
    if (!el) return;
    if (type.startsWith('pointer')) {
      el.dispatchEvent(new PointerEvent(type, makePointerOpts(x, y, extra)));
    } else {
      el.dispatchEvent(new MouseEvent(type, makeMouseOpts(x, y, extra)));
    }
  }

  function setNativeValue(el, value) {
    const tag = el.tagName.toLowerCase();
    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  async function actionClick(args = {}) {
    const t = defaultTimings(Boolean(args._inBatch));
    const delayMs = Math.max(0, Number(args.delayMs ?? t.clickDelayMs));
    const pt = resolvePoint(args.ref, args.x, args.y, true);
    if (pt.error) {
      cursorCmd('error', { label: 'не нашёл…' });
      return { ok: false, error: pt.error };
    }

    cursorCmd('click', { x: pt.x, y: pt.y, kind: pt.kind, rect: pt.rect, label: args.doubleClick ? 'двойной клик!' : 'кликаю!' });
    if (delayMs > 0) await sleep(delayMs);

    let el = pt.el || document.elementFromPoint(pt.x, pt.y);
    if (!el || isInsideCursorHost(el)) {
      cursorCmd('error', { label: 'мимо…' });
      return { ok: false, error: 'No target element at coordinates.' };
    }

    // Fail loudly if clicking a disabled button so ccs_batch stops instead of silently skipping
    const disabledBtn = el.closest && el.closest('button[disabled], [aria-disabled="true"]');
    if (disabledBtn) {
      cursorCmd('error', { label: 'недоступно…' });
      return { ok: false, error: 'Target button is disabled.' };
    }

    // When ref points to an <svg>/<path>, escalate click to nearest clickable control / option row for React handlers
    const elTag = el.tagName ? el.tagName.toLowerCase() : '';
    if (args.ref && (elTag === 'svg' || elTag === 'path' || elTag === 'circle' || elTag === 'rect')) {
      const semantic = el.closest && el.closest('label, button, a, [role="radio"], [role="checkbox"], [role="option"]');
      if (semantic && semantic !== document.body) {
        el = semantic;
      } else {
        let cur = el.parentElement;
        while (cur && cur !== document.body && ['svg', 'g', 'path'].includes(cur.tagName.toLowerCase())) {
          cur = cur.parentElement;
        }
        let best = cur && cur !== document.body ? cur : null;
        for (let depth = 0; depth < 3 && cur && cur !== document.body; depth += 1) {
          const cr = cur.getBoundingClientRect();
          if (cr.height > 260) break;
          if (cleanText(cur.innerText || '', 40) && window.getComputedStyle(cur).cursor === 'pointer') {
            best = cur;
            break;
          }
          cur = cur.parentElement;
        }
        if (best) el = best;
      }
    }

    dispatchPointerMouse(el, 'pointerover', pt.x, pt.y);
    dispatchPointerMouse(el, 'mouseover', pt.x, pt.y);
    dispatchPointerMouse(el, 'pointerdown', pt.x, pt.y, { button: 0, buttons: 1 });
    dispatchPointerMouse(el, 'mousedown', pt.x, pt.y, { button: 0, buttons: 1 });
    if (typeof el.focus === 'function') {
      try { el.focus({ preventScroll: true }); } catch (_) {}
    }
    dispatchPointerMouse(el, 'pointerup', pt.x, pt.y, { button: 0, buttons: 0 });
    dispatchPointerMouse(el, 'mouseup', pt.x, pt.y, { button: 0, buttons: 0 });
    if (typeof el.click === 'function') {
      el.click();
    } else {
      dispatchPointerMouse(el, 'click', pt.x, pt.y, { button: 0, detail: 1 });
    }

    if (args.doubleClick) {
      await sleep(55);
      dispatchPointerMouse(el, 'pointerdown', pt.x, pt.y, { button: 0, buttons: 1, detail: 2 });
      dispatchPointerMouse(el, 'mousedown', pt.x, pt.y, { button: 0, buttons: 1, detail: 2 });
      dispatchPointerMouse(el, 'pointerup', pt.x, pt.y, { button: 0, buttons: 0, detail: 2 });
      dispatchPointerMouse(el, 'mouseup', pt.x, pt.y, { button: 0, buttons: 0, detail: 2 });
      dispatchPointerMouse(el, 'click', pt.x, pt.y, { button: 0, detail: 2 });
      dispatchPointerMouse(el, 'dblclick', pt.x, pt.y, { button: 0, detail: 2 });
    }

    emitNextHint(el, 'click', args._nextHint || null);
    return { ok: true, tag: el.tagName.toLowerCase(), x: pt.x, y: pt.y };
  }

  async function actionHover(args = {}) {
    const t = defaultTimings(Boolean(args._inBatch));
    const delayMs = Math.max(0, Number(args.delayMs ?? t.hoverDelayMs));
    const pt = resolvePoint(args.ref, args.x, args.y, true);
    if (pt.error) {
      cursorCmd('error', { label: 'не нашёл…' });
      return { ok: false, error: pt.error };
    }

    cursorCmd('hover', { x: pt.x, y: pt.y, kind: pt.kind, rect: pt.rect, label: 'навожу…' });
    await sleep(delayMs);

    const el = pt.el || document.elementFromPoint(pt.x, pt.y);
    if (el && !isInsideCursorHost(el)) {
      dispatchPointerMouse(el, 'pointerover', pt.x, pt.y);
      dispatchPointerMouse(el, 'pointerenter', pt.x, pt.y);
      dispatchPointerMouse(el, 'mouseover', pt.x, pt.y);
      dispatchPointerMouse(el, 'mouseenter', pt.x, pt.y);
      dispatchPointerMouse(el, 'pointermove', pt.x, pt.y);
      dispatchPointerMouse(el, 'mousemove', pt.x, pt.y);
    }
    return { ok: true, x: pt.x, y: pt.y, rect: pt.rect };
  }

  async function actionFill(args = {}) {
    const t = defaultTimings(Boolean(args._inBatch));
    const orbitMs = Math.max(0, Number(args.orbitMs ?? t.orbitMs));
    const hoverLeadMs = orbitMs === 0 ? 0 : t.hoverLeadMs;
    const typeWaitMs = orbitMs === 0 ? 55 : t.typeLeadMs;
    const charDelayMs = orbitMs === 0 ? 0 : t.charDelayMs;
    const value = String(args.value ?? '');
    const clear = args.clear !== false;
    const pt = resolvePoint(args.ref, args.x, args.y, true);
    if (pt.error || !pt.el) {
      cursorCmd('error', { label: 'нет поля…' });
      return { ok: false, error: pt.error || 'Input element not found.' };
    }
    const el = pt.el;

    if (hoverLeadMs > 0) {
      cursorCmd('hover', { x: pt.x, y: pt.y, kind: 'input', rect: pt.rect, label: 'к полю…' });
      await sleep(hoverLeadMs);
    }

    if (orbitMs > 0) {
      const rx = pt.rect ? Math.max(48, Math.round(pt.rect.w / 2 + 28)) : 72;
      const ry = pt.rect ? Math.max(30, Math.round(pt.rect.h / 2 + 22)) : 36;
      cursorCmd('orbit', { x: pt.x, y: pt.y, rx, ry, label: 'готовлюсь к вводу…', durationMs: orbitMs + 260 });
      await sleep(orbitMs);
    }

    const chunkSize = value.length > 20 ? Math.ceil(value.length / 12) : 1;
    const estTypingMs = charDelayMs > 0 && value.length > 0
      ? Math.ceil(value.length / chunkSize) * charDelayMs
      : 0;
    const typeDur = Math.max(900, Math.min(2800, 620 + typeWaitMs + estTypingMs));
    cursorCmd('type', { x: pt.x, y: pt.y, label: 'ввожу ответ…', durationMs: typeDur });
    await sleep(typeWaitMs);

    try { el.focus({ preventScroll: true }); } catch (_) {}

    const tag = el.tagName.toLowerCase();
    const applyFieldValue = (nextVal, chData, inputType) => {
      if (tag === 'input' || tag === 'textarea') {
        const prevVal = el.value;
        setNativeValue(el, nextVal);
        // Ensure React's internal _valueTracker detects changes even when clearing to ""
        const tracker = el._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') {
          tracker.setValue(prevVal === nextVal ? '__ccs_reset__' : prevVal);
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: chData, inputType }));
      } else {
        el.textContent = nextVal;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: chData, inputType }));
      }
    };

    if (tag === 'input' || tag === 'textarea' || el.isContentEditable) {
      const base = clear ? '' : (tag === 'input' || tag === 'textarea' ? (el.value || '') : (el.textContent || ''));
      if (charDelayMs > 0 && value.length > 0) {
        if (clear && (tag === 'input' || tag === 'textarea' ? el.value : el.textContent)) {
          applyFieldValue('', null, 'deleteContentBackward');
          await sleep(45);
        }
        for (let i = 0; i < value.length; i += chunkSize) {
          const piece = value.slice(i, i + chunkSize);
          applyFieldValue(base + value.slice(0, i + chunkSize), piece, 'insertText');
          if (i + chunkSize < value.length) await sleep(charDelayMs);
        }
      } else {
        const nextVal = base + value;
        const inputType = nextVal === '' ? 'deleteContentBackward' : 'insertText';
        applyFieldValue(nextVal, value || null, inputType);
      }
      if (tag === 'input' || tag === 'textarea') {
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (charDelayMs > 0) await sleep(180);
    } else {
      cursorCmd('error', { label: 'не текстовое поле' });
      return { ok: false, error: `Element <${tag}> is not fillable.` };
    }

    if (args.submit) {
      await sleep(120);
      await actionPressKey({ key: 'Enter', ref: args.ref, skipCursor: true });
    }

    emitNextHint(el, 'fill', args._nextHint || null);
    return { ok: true, tag, length: value.length };
  }

  async function actionSelect(args = {}) {
    const pt = resolvePoint(args.ref, undefined, undefined, true);
    if (pt.error || !pt.el || pt.el.tagName.toLowerCase() !== 'select') {
      cursorCmd('error', { label: 'нет списка…' });
      return { ok: false, error: pt.error || 'Target element is not a <select>.' };
    }
    const sel = pt.el;
    const opts = Array.from(sel.options || []);
    let target = null;
    if (args.value !== undefined) {
      target = opts.find((o) => o.value === String(args.value));
    }
    if (!target && args.label !== undefined) {
      const want = String(args.label).trim().toLowerCase();
      target = opts.find((o) => o.text.trim().toLowerCase() === want) ||
        opts.find((o) => o.text.trim().toLowerCase().includes(want));
    }
    if (!target) {
      cursorCmd('error', { label: 'нет варианта…' });
      return { ok: false, error: `Option not found (value=${args.value}, label=${args.label}).` };
    }

    cursorCmd('select', { x: pt.x, y: pt.y, rect: pt.rect, label: 'выбираю…' });
    await sleep(220);
    sel.value = target.value;
    target.selected = true;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    emitNextHint(sel, 'select', args._nextHint || null);
    return { ok: true, value: target.value, label: target.text.trim() };
  }

  function findDraggable(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.getAttribute('draggable') === 'true') return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  async function waitForLayoutStable(el, maxWaitMs = 600) {
    if (!el || !el.isConnected) return;
    const deadline = Date.now() + maxWaitMs;
    let prev = el.getBoundingClientRect();
    let stableReads = 0;
    while (Date.now() < deadline) {
      await sleep(stableReads === 0 ? 55 : 65);
      if (!el.isConnected) return;
      const cur = el.getBoundingClientRect();
      if (Math.abs(cur.top - prev.top) <= 1 && Math.abs(cur.left - prev.left) <= 1) {
        stableReads += 1;
        if (stableReads >= 1) return;
      } else {
        stableReads = 0;
      }
      prev = cur;
    }
  }

  function readAriaLiveText() {
    const nodes = document.querySelectorAll('[aria-live="assertive"], [aria-live="polite"], [role="status"], [role="alert"]');
    const parts = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (isInsideCursorHost(n)) continue;
      const txt = (n.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) parts.push(txt.slice(0, 120));
    }
    return parts.join(' | ').slice(0, 180);
  }

  function scrollPairIntoView(fromEl, toEl) {
    if (!fromEl || !toEl) return false;
    const padTop = 58;
    const padBottom = 74;
    const vh = window.innerHeight;
    const r1 = fromEl.getBoundingClientRect();
    const r2 = toEl.getBoundingClientRect();
    const inSafe = (r) => r.top >= padTop && r.bottom <= vh - padBottom;
    if (inSafe(r1) && inSafe(r2)) return false;

    const minTop = Math.min(r1.top, r2.top);
    const maxBot = Math.max(r1.bottom, r2.bottom);
    const span = maxBot - minTop;
    const container = findScrollableContainer();

    let scrollDelta = 0;
    if (span <= vh - padTop - padBottom) {
      // Both fit on screen together: center their midpoint in one single scroll
      const mid = (minTop + maxBot) / 2;
      scrollDelta = Math.round(mid - vh / 2);
    } else if (!inSafe(r1)) {
      // Taller than viewport: bring start point cleanly into upper-safe band
      const targetY = r2.top >= r1.top ? padTop + 48 : vh - padBottom - 48;
      scrollDelta = Math.round((r1.top + r1.height / 2) - targetY);
    }

    if (Math.abs(scrollDelta) > 4) {
      if (container) {
        container.scrollBy({ top: scrollDelta, behavior: 'instant' });
      } else {
        window.scrollBy({ top: scrollDelta, behavior: 'instant' });
      }
      return true;
    }
    return false;
  }

  async function performSingleDrag(args = {}) {
    let fromPt;
    let toPt;

    if (args.fromRef && args.toRef) {
      const fromEl = resolveElement(args.fromRef);
      if (!fromEl) {
        cursorCmd('error', { label: 'нет старта…' });
        return { ok: false, error: `from: Element ref "${args.fromRef}" not found or detached. Take a fresh ccs_snapshot.` };
      }
      const toEl = resolveElement(args.toRef);
      if (!toEl) {
        cursorCmd('error', { label: 'нет цели…' });
        return { ok: false, error: `to: Element ref "${args.toRef}" not found or detached. Take a fresh ccs_snapshot.` };
      }
      // Wait for any banner / reflow animation to finish BEFORE measuring rects
      await waitForLayoutStable(fromEl, 600);
      // Single coordinated scroll BEFORE measuring both rects so fromPt is never stale
      const didScroll = scrollPairIntoView(fromEl, toEl);
      if (didScroll) {
        await sleep(80);
        await waitForLayoutStable(fromEl, 400);
      } else {
        await sleep(20);
      }
      const fr = getRectObj(fromEl);
      const tr = getRectObj(toEl);
      fromPt = { el: fromEl, x: fr.cx, y: fr.cy, rect: { x: fr.x, y: fr.y, w: fr.w, h: fr.h }, kind: detectKind(fromEl) };
      toPt = { el: toEl, x: tr.cx, y: tr.cy, rect: { x: tr.x, y: tr.y, w: tr.w, h: tr.h }, kind: detectKind(toEl) };
    } else {
      fromPt = resolvePoint(args.fromRef, args.fromX, args.fromY, Boolean(args.fromRef));
      if (fromPt.error) {
        cursorCmd('error', { label: 'нет старта…' });
        return { ok: false, error: `from: ${fromPt.error}` };
      }
      toPt = resolvePoint(args.toRef, args.toX, args.toY, false);
      if (toPt.error) {
        cursorCmd('error', { label: 'нет цели…' });
        return { ok: false, error: `to: ${toPt.error}` };
      }
    }

    const steps = Math.max(3, Math.min(40, Number(args.steps) || 6));
    const durationMs = Math.max(120, Math.min(4000, Number(args.durationMs) || 240));
    const stepDelay = Math.max(12, Math.round(durationMs / steps));

    cursorCmd('drag', {
      fromX: fromPt.x,
      fromY: fromPt.y,
      toX: toPt.x,
      toY: toPt.y,
      toRect: toPt.rect,
      label: 'соединяю…',
      durationMs: durationMs + 300,
    });

    const startEl = fromPt.el || document.elementFromPoint(fromPt.x, fromPt.y);
    if (!startEl || isInsideCursorHost(startEl)) {
      cursorCmd('error', { label: 'мимо…' });
      return { ok: false, error: 'No source element at start point.' };
    }

    const toSizeBefore = toPt.el ? `${toPt.rect.w}x${toPt.rect.h}` : '';
    const ariaBefore = readAriaLiveText();
    const isDotDrag = Boolean(
      fromPt.rect && toPt.rect && fromPt.rect.w <= 34 && fromPt.rect.h <= 34 && toPt.rect.w <= 34 && toPt.rect.h <= 34
    );

    const dragSource = findDraggable(startEl);
    let dataTransfer = null;
    let html5Active = false;

    dispatchPointerMouse(startEl, 'pointerdown', fromPt.x, fromPt.y, { button: 0, buttons: 1 });
    dispatchPointerMouse(startEl, 'mousedown', fromPt.x, fromPt.y, { button: 0, buttons: 1 });

    if (dragSource && typeof DataTransfer === 'function' && typeof DragEvent === 'function') {
      try {
        dataTransfer = new DataTransfer();
        dragSource.dispatchEvent(new DragEvent('dragstart', { ...makeMouseOpts(fromPt.x, fromPt.y), dataTransfer }));
        html5Active = true;
      } catch (_) {
        html5Active = false;
      }
    }
    // Brief hold so @dnd-kit PointerSensor activates cleanly before movement starts
    await sleep(35);

    let lastOverEl = startEl;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = 1 - Math.pow(1 - t, 2);
      const cx = Math.round(fromPt.x + (toPt.x - fromPt.x) * e);
      const cy = Math.round(fromPt.y + (toPt.y - fromPt.y) * e);
      const hit = document.elementFromPoint(cx, cy);
      const curEl = (hit && !isInsideCursorHost(hit)) ? hit : (toPt.el || lastOverEl || startEl);
      if (curEl && !isInsideCursorHost(curEl)) {
        dispatchPointerMouse(curEl, 'pointermove', cx, cy, { button: 0, buttons: 1 });
        dispatchPointerMouse(curEl, 'mousemove', cx, cy, { button: 0, buttons: 1 });
        if (html5Active && dataTransfer) {
          if (curEl !== lastOverEl) {
            if (lastOverEl) {
              lastOverEl.dispatchEvent(new DragEvent('dragleave', { ...makeMouseOpts(cx, cy), dataTransfer }));
            }
            curEl.dispatchEvent(new DragEvent('dragenter', { ...makeMouseOpts(cx, cy), dataTransfer }));
          }
          curEl.dispatchEvent(new DragEvent('dragover', { ...makeMouseOpts(cx, cy), dataTransfer }));
        }
        lastOverEl = curEl;
      }
      await sleep(stepDelay);
    }

    const dropHit = document.elementFromPoint(toPt.x, toPt.y);
    const dropEl = (dropHit && !isInsideCursorHost(dropHit)) ? dropHit : (toPt.el || lastOverEl);
    // Final settling move + hold at exact target so @dnd-kit locks collision onto the final droppable
    if (dropEl && !isInsideCursorHost(dropEl)) {
      dispatchPointerMouse(dropEl, 'pointermove', toPt.x, toPt.y, { button: 0, buttons: 1 });
      dispatchPointerMouse(dropEl, 'mousemove', toPt.x, toPt.y, { button: 0, buttons: 1 });
    }
    await sleep(35);

    let dropped = false;
    let dropBefore = '';
    if (dropEl && !isInsideCursorHost(dropEl)) {
      dropBefore = `${dropEl.childElementCount}:${(dropEl.innerText || '').trim().slice(0, 40)}`;
      if (html5Active && dataTransfer) {
        dropEl.dispatchEvent(new DragEvent('drop', { ...makeMouseOpts(toPt.x, toPt.y), dataTransfer }));
        dragSource.dispatchEvent(new DragEvent('dragend', { ...makeMouseOpts(toPt.x, toPt.y), dataTransfer }));
        dropped = true;
      }
      dispatchPointerMouse(dropEl, 'pointerup', toPt.x, toPt.y, { button: 0, buttons: 0 });
      dispatchPointerMouse(dropEl, 'mouseup', toPt.x, toPt.y, { button: 0, buttons: 0 });
    }

    await sleep(60);
    const dropAfter = dropEl && dropEl.isConnected
      ? `${dropEl.childElementCount}:${(dropEl.innerText || '').trim().slice(0, 40)}`
      : '__detached__';
    let toSizeChanged = false;
    if (toPt.el && toPt.el.isConnected && toSizeBefore) {
      const trAfter = getRectObj(toPt.el);
      toSizeChanged = `${trAfter.w}x${trAfter.h}` !== toSizeBefore;
    }
    const ariaAfter = readAriaLiveText();
    const ariaLiveChanged = ariaAfter && ariaAfter !== ariaBefore ? ariaAfter : undefined;
    const hitChanged = Boolean(toSizeChanged || (dropEl && (dropAfter !== dropBefore || !dropEl.isConnected)));

    // Auto-retry once for connector dots when a banner/layout shift caused a miss
    if (isDotDrag && !hitChanged && !args._retried && args.fromRef && args.toRef) {
      await sleep(180);
      return performSingleDrag({ ...args, _retried: true });
    }

    const out = {
      ok: true,
      from: { x: fromPt.x, y: fromPt.y, tag: startEl.tagName.toLowerCase() },
      to: { x: toPt.x, y: toPt.y, tag: dropEl ? dropEl.tagName.toLowerCase() : null },
      html5Drag: dropped,
      changed: hitChanged,
      retried: Boolean(args._retried),
    };
    if (ariaLiveChanged) out.ariaLive = ariaLiveChanged;
    return out;
  }

  async function actionDrag(args = {}) {
    if (Array.isArray(args.pairs) && args.pairs.length > 0) {
      const results = [];
      for (let i = 0; i < args.pairs.length; i++) {
        const pair = args.pairs[i] || {};
        // Re-resolve refs fresh before each drag so layout shifts are compensated automatically
        const res = await performSingleDrag({
          ...pair,
          steps: pair.steps ?? args.steps,
          durationMs: pair.durationMs ?? args.durationMs,
        });
        results.push(res);
        if (!res.ok) return { ok: false, count: results.length, results, error: res.error };
        // Give React time to mount warning banners after pair 1; performSingleDrag also waits for layout stability
        if (i < args.pairs.length - 1) await sleep(i === 0 ? 150 : 60);
      }
      emitNextHint(null, 'drag', args._nextHint || null);
      return { ok: true, count: results.length, results };
    }
    const single = await performSingleDrag(args);
    if (single.ok) emitNextHint(null, 'drag', args._nextHint || null);
    return single;
  }

  function findScrollableContainer() {
    if (document.documentElement.scrollHeight > window.innerHeight + 24) {
      return null; // Use window scroll when document itself scrolls
    }
    let best = null;
    let bestScore = 0;
    const els = document.querySelectorAll('div, main, section, article');
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (isInsideCursorHost(el)) continue;
      if (el.scrollHeight <= el.clientHeight + 24) continue;
      const st = window.getComputedStyle(el);
      if (st.overflowY !== 'auto' && st.overflowY !== 'scroll' && st.overflowY !== 'overlay') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 180) continue;
      const score = r.width * r.height;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  async function actionScroll(args = {}) {
    if (args.ref) {
      const pt = resolvePoint(args.ref, undefined, undefined, true, true);
      if (pt.error) {
        cursorCmd('error', { label: 'не нашёл…' });
        return { ok: false, error: pt.error };
      }
      cursorCmd('scroll', { deltaY: 120, label: 'прокручиваю…', durationMs: 420 });
      await sleep(80);
      const r = getRectObj(pt.el);
      return { ok: true, scrollY: Math.round(window.scrollY), targetY: r.cy };
    }
    const dx = Number(args.deltaX) || 0;
    const dy = Number(args.deltaY ?? 480);
    cursorCmd('scroll', { deltaY: dy, label: 'листаю страницу…', durationMs: 550 });
    const container = findScrollableContainer();
    if (container) {
      container.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      await sleep(100);
      return {
        ok: true,
        target: container.tagName.toLowerCase(),
        scrollY: Math.round(container.scrollTop),
        scrollHeight: container.scrollHeight,
      };
    }
    window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
    await sleep(100);
    return { ok: true, target: 'window', scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight };
  }

  async function actionPressKey(args = {}) {
    const key = String(args.key || '');
    if (!key) return { ok: false, error: 'key is required.' };
    let target = document.activeElement || document.body;
    if (args.ref) {
      const el = resolveElement(args.ref);
      if (!el) return { ok: false, error: `Element ref "${args.ref}" not found.` };
      target = el;
      try { el.focus({ preventScroll: true }); } catch (_) {}
    }
    if (!args.skipCursor) {
      cursorCmd('type', { label: `жму ${key}…`, durationMs: 750 });
    }
    const specialKeys = {
      Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46,
      ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
      Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45,
      Shift: 16, Control: 17, Alt: 18, Meta: 91, ' ': 32,
    };
    const tag = (target.tagName || '').toLowerCase();
    const isEditable = tag === 'input' || tag === 'textarea' || Boolean(target.isContentEditable);
    const isFnKey = /^F([1-9]|1[0-2])$/.test(key);
    const isMultiCharText = key.length > 1 && !specialKeys[key] && !isFnKey && !args.ctrl && !args.alt;

    const dispatchSingleChar = (ch) => {
      const kc = ch.toUpperCase().charCodeAt(0);
      const cc = ch.charCodeAt(0);
      const chCode = /^[0-9]$/.test(ch) ? `Digit${ch}`
        : ch === ',' ? 'Comma'
          : ch === '.' ? 'Period'
            : ch === '-' ? 'Minus'
              : ch === ' ' ? 'Space'
                : `Key${ch.toUpperCase()}`;
      const chOpts = {
        key: ch,
        code: chCode,
        keyCode: kc,
        which: kc,
        bubbles: true,
        cancelable: true,
        ctrlKey: Boolean(args.ctrl),
        shiftKey: Boolean(args.shift),
        altKey: Boolean(args.alt),
      };
      target.dispatchEvent(new KeyboardEvent('keydown', chOpts));
      target.dispatchEvent(new KeyboardEvent('keypress', { ...chOpts, keyCode: cc, which: cc, charCode: cc }));
      if (isEditable && !chOpts.ctrlKey && !chOpts.altKey) {
        let inserted = false;
        try { inserted = document.execCommand('insertText', false, ch); } catch (_) {}
        if (!inserted && (tag === 'input' || tag === 'textarea')) {
          const start = typeof target.selectionStart === 'number' ? target.selectionStart : target.value.length;
          const end = typeof target.selectionEnd === 'number' ? target.selectionEnd : start;
          const nextVal = target.value.slice(0, start) + ch + target.value.slice(end);
          setNativeValue(target, nextVal);
          try { target.setSelectionRange(start + ch.length, start + ch.length); } catch (_) {}
          target.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: ch, inputType: 'insertText' }));
        }
      }
      target.dispatchEvent(new KeyboardEvent('keyup', chOpts));
    };

    if (isMultiCharText) {
      // Loop char-by-char so MathQuill and keydown/keypress-driven fields receive every character cleanly
      for (const ch of key) {
        dispatchSingleChar(ch);
      }
      return { ok: true, key, inserted: isEditable, count: key.length, targetTag: tag };
    }

    if (key.length === 1) {
      dispatchSingleChar(key);
      return { ok: true, key, targetTag: tag };
    }

    const keyCode = specialKeys[key] || 0;
    const opts = {
      key,
      code: key,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true,
      ctrlKey: Boolean(args.ctrl),
      shiftKey: Boolean(args.shift),
      altKey: Boolean(args.alt),
    };
    target.dispatchEvent(new KeyboardEvent('keydown', opts));
    if (key === 'Enter') {
      target.dispatchEvent(new KeyboardEvent('keypress', { ...opts, keyCode: 13, which: 13, charCode: 13 }));
    }
    if (isEditable && !opts.ctrlKey && !opts.altKey) {
      if (key === 'Backspace') {
        try { document.execCommand('delete', false); } catch (_) {}
      } else if (key === 'Delete') {
        try { document.execCommand('forwardDelete', false); } catch (_) {}
      }
    }
    target.dispatchEvent(new KeyboardEvent('keyup', opts));

    if (key === 'Enter' && target.form) {
      if (typeof target.form.requestSubmit === 'function') {
        target.form.requestSubmit();
      } else {
        target.form.submit();
      }
    }
    return { ok: true, key, targetTag: tag };
  }

  function findMatch(text, selector) {
    if (selector) {
      try {
        const el = document.querySelector(selector);
        if (el && isVisible(el)) return el;
      } catch (_) {
        return null;
      }
    }
    if (text) {
      const needle = String(text).toLowerCase();
      if ((document.body?.innerText || '').toLowerCase().includes(needle)) {
        // Try to locate the tightest visible element containing the text for highlight
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          if (node.nodeValue && node.nodeValue.toLowerCase().includes(needle)) {
            const p = node.parentElement;
            if (p && isVisible(p)) return p;
          }
        }
        return document.body;
      }
    }
    return null;
  }

  async function actionWaitFor(args = {}) {
    const text = args.text ? String(args.text) : '';
    const selector = args.selector ? String(args.selector) : '';
    const timeoutMs = Math.max(200, Math.min(20000, Number(args.timeoutMs) || 5000));
    if (!text && !selector) return { ok: false, error: 'Provide text or selector.' };

    cursorCmd('search', { label: 'ищу нужный элемент…', durationMs: Math.min(timeoutMs, 2600) });

    const immediate = findMatch(text, selector);
    if (immediate) {
      const r = getRectObj(immediate);
      cursorCmd('searchFound', { x: r.cx, y: r.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, label: 'нашёл!' });
      return { ok: true, found: true, waitedMs: 0 };
    }

    const started = Date.now();
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      let poll = null;
      let obs = null;

      const finish = (el) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (poll) clearInterval(poll);
        if (obs) obs.disconnect();
        const waitedMs = Date.now() - started;
        if (el) {
          const r = getRectObj(el);
          cursorCmd('searchFound', { x: r.cx, y: r.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h }, label: 'нашёл!' });
          resolve({ ok: true, found: true, waitedMs });
        } else {
          cursorCmd('error', { label: 'не дождался…' });
          resolve({ ok: false, found: false, waitedMs, error: `Timed out waiting for ${selector || text}` });
        }
      };

      const check = () => {
        const el = findMatch(text, selector);
        if (el) finish(el);
      };

      obs = new MutationObserver(check);
      obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
      poll = setInterval(check, 200);
      timer = setTimeout(() => finish(null), timeoutMs);
    });
  }

  function peekStepHint(step) {
    if (!step) return null;
    if (step.ref) {
      const el = resolveElement(step.ref);
      if (el && isVisible(el)) {
        const r = getRectObj(el);
        return { x: r.cx, y: r.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h } };
      }
    }
    if (typeof step.x === 'number' && typeof step.y === 'number') {
      return { x: Math.round(step.x), y: Math.round(step.y), rect: null };
    }
    if (step.fromRef) {
      const el = resolveElement(step.fromRef);
      if (el && isVisible(el)) {
        const r = getRectObj(el);
        return { x: r.cx, y: r.cy, rect: { x: r.x, y: r.y, w: r.w, h: r.h } };
      }
    }
    return null;
  }

  async function actionBatch(args = {}) {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    if (steps.length === 0) return { ok: false, error: 'steps array is required.' };
    const continueOnError = Boolean(args.continueOnError);
    const results = [];

    for (let i = 0; i < steps.length; i++) {
      const st = steps[i] || {};
      const act = st.action;
      const nextHint = peekStepHint(steps[i + 1]);
      let res;
      if (act === 'wait') {
        const ms = Math.max(0, Math.min(10000, Number(st.ms) || 150));
        await sleep(ms);
        res = { ok: true, waitedMs: ms };
      } else if (act === 'click') {
        res = await actionClick({ _inBatch: true, _nextHint: nextHint, ...st });
      } else if (act === 'fill') {
        res = await actionFill({ _inBatch: true, _nextHint: nextHint, ...st });
      } else if (act === 'select') {
        res = await actionSelect({ _inBatch: true, _nextHint: nextHint, ...st });
      } else if (act === 'hover') {
        res = await actionHover({ _inBatch: true, ...st });
      } else if (act === 'drag') {
        res = await actionDrag({ steps: 6, durationMs: 220, _nextHint: nextHint, ...st });
      } else if (act === 'scroll') {
        res = await actionScroll(st);
      } else if (act === 'press_key') {
        res = await actionPressKey(st);
      } else if (act === 'wait_for') {
        res = await actionWaitFor(st);
      } else {
        res = { ok: false, error: `Unsupported batch step action: ${act}` };
      }
      results.push({ step: i, action: act, ...res });
      if (!res.ok && !continueOnError) {
        return { ok: false, completed: results.length, results, error: res.error };
      }
    }

    const out = { ok: true, completed: results.length, results };
    if (args.snapshotAfter) {
      const settleMs = Math.max(0, Math.min(3000, Number(args.settleMs ?? 180)));
      if (settleMs > 0) await sleep(settleMs);
      await waitForPaint({ maxImgWaitMs: 900 });
      const snap = collectSnapshot(args.snapshotOpts || {});
      if (snap.ok) {
        out.snapshot = snap.snapshot;
        out.refs = snap.refs;
      }
    }
    return out;
  }

  function findCropRect(args = {}) {
    let el = null;
    if (args.cropRef) {
      el = resolveElement(args.cropRef);
    } else if (args.cropSelector) {
      try { el = document.querySelector(args.cropSelector); } catch (_) { el = null; }
    } else if (args.cropMedia) {
      let bestArea = 0;
      for (const m of document.querySelectorAll('img, canvas, svg')) {
        if (!isVisible(m)) continue;
        const r = m.getBoundingClientRect();
        if (r.width < 80 || r.height < 80) continue;
        if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          el = m;
        }
      }
    }
    if (!el || !isVisible(el)) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  }

  async function waitForPaint(args = {}) {
    const maxImgWaitMs = Math.max(200, Math.min(2500, Number(args.maxImgWaitMs) || 1200));
    const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
      if (isInsideCursorHost(img)) return false;
      const r = img.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
    });
    const pending = imgs
      .filter((img) => !img.complete)
      .map(
        (img) =>
          new Promise((resolve) => {
            const done = () => resolve();
            img.addEventListener('load', done, { once: true });
            img.addEventListener('error', done, { once: true });
          })
      );
    if (pending.length) {
      await Promise.race([Promise.all(pending), sleep(maxImgWaitMs)]);
    }
    const decodes = imgs
      .filter((img) => img.complete && img.naturalWidth > 0 && typeof img.decode === 'function')
      .map((img) => img.decode().catch(() => {}));
    if (decodes.length) {
      await Promise.race([Promise.all(decodes), sleep(500)]);
    }
    // Force layout flush and wait for two compositor frames (bounded so throttled tabs never hang)
    void document.documentElement.offsetHeight;
    await Promise.race([
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      sleep(250),
    ]);
    const cropRect = (args.cropRef || args.cropSelector || args.cropMedia) ? findCropRect(args) : null;
    return {
      ok: true,
      url: location.href,
      title: document.title,
      imagesChecked: imgs.length,
      cropRect,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'CCS_CMD') return;
    const { action, args } = msg;

    (async () => {
      switch (action) {
        case 'snapshot': return collectSnapshot(args);
        case 'click': return actionClick(args);
        case 'hover': return actionHover(args);
        case 'fill': return actionFill(args);
        case 'select': return actionSelect(args);
        case 'drag': return actionDrag(args);
        case 'batch': return actionBatch(args);
        case 'scroll': return actionScroll(args);
        case 'press_key': return actionPressKey(args);
        case 'wait_for': return actionWaitFor(args);
        case 'wait_for_paint': return waitForPaint(args);
        case 'cursor':
          cursorCmd(args?.action || 'idle', args || {});
          return { ok: true };
        default:
          return { ok: false, error: `Unknown CCS action: ${action}` };
      }
    })()
      .then(sendResponse)
      .catch((err) => {
        cursorCmd('error', { label: 'ошибка…' });
        sendResponse({ ok: false, error: err?.message || String(err) });
      });

    return true;
  });
})();
