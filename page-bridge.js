(() => {
  if (window.__aiCursor && window.__aiCursor.__installed) return;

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

  function resolveTarget(target, y) {
    if (typeof target === 'number' && typeof y === 'number') {
      return { x: target, y, kind: 'generic', rect: null };
    }
    let el = null;
    if (typeof target === 'string') {
      try {
        el = document.querySelector(target);
      } catch (_) {
        el = null;
      }
    } else if (target && target.nodeType === 1) {
      el = target;
    }
    if (el) {
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        kind: detectKind(el),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      };
    }
    return null;
  }

  function send(action, payload = {}) {
    document.dispatchEvent(
      new CustomEvent('ai-cursor-cmd', {
        detail: { action, ...payload },
      })
    );
  }

  window.__aiCursor = {
    __installed: true,
    moveTo(target, y, label) {
      const pt = resolveTarget(target, y);
      if (!pt) return false;
      send('moveTo', { ...pt, label: typeof label === 'string' ? label : '' });
      return true;
    },
    hover(target, y, label = 'навожу…') {
      const pt = resolveTarget(target, y);
      if (!pt) return false;
      send('hover', { ...pt, label });
      return true;
    },
    click(target, y, label = 'кликаю!') {
      const pt = resolveTarget(target, y);
      if (!pt) return false;
      send('click', { ...pt, label });
      return true;
    },
    orbit(target, label = 'готовлюсь к вводу…', durationMs = 1800) {
      const pt = resolveTarget(target);
      const rx = pt && pt.rect ? Math.max(48, Math.round(pt.rect.w / 2 + 28)) : 72;
      const ry = pt && pt.rect ? Math.max(30, Math.round(pt.rect.h / 2 + 22)) : 36;
      send('orbit', { ...(pt || {}), rx, ry, label, durationMs });
      return true;
    },
    type(target, label = 'ввожу ответ…', durationMs = 1800) {
      const pt = resolveTarget(target);
      send('type', { ...(pt || {}), label, durationMs });
      return true;
    },
    scroll(deltaY = 240, label = 'листаю страницу…', durationMs = 750) {
      send('scroll', { deltaY, label, durationMs });
      return true;
    },
    drag(from, to, label = 'соединяю…', durationMs = 1300) {
      const a = resolveTarget(from);
      const b = resolveTarget(to);
      if (!a || !b) return false;
      send('drag', { fromX: a.x, fromY: a.y, toX: b.x, toY: b.y, toRect: b.rect || null, label, durationMs });
      return true;
    },
    select(target, label = 'выбираю…') {
      const pt = resolveTarget(target);
      if (!pt) return false;
      send('select', { ...pt, label });
      return true;
    },
    capture(label = 'смотрю картинку…') {
      send('capture', { label });
      return true;
    },
    error(label = 'не нашёл…') {
      send('error', { label });
      return true;
    },
    search(target, label = 'ищу нужный элемент…', durationMs = 1900) {
      const pt = target ? resolveTarget(target) : null;
      send('search', { ...(pt || {}), label, durationMs });
      return true;
    },
    searchFound(target, y, label = 'нашёл!') {
      const pt = resolveTarget(target, y);
      if (!pt) return false;
      send('searchFound', { x: pt.x, y: pt.y, rect: pt.rect, label });
      return true;
    },
    wait(label = 'читаю страницу…', durationMs = 8000) {
      send('wait', { label, durationMs });
      return true;
    },
    idle(force = true) {
      send('idle', { force });
      return true;
    },
    demo() {
      send('demo');
      return true;
    },
    setEnabled(enabled) {
      send('setEnabled', { enabled: Boolean(enabled) });
      return true;
    },
    setConfig(partial) {
      send('setConfig', { config: partial || {} });
      return true;
    },
  };
})();
