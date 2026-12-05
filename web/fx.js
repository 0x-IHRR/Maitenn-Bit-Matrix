// 视觉质感微交互：双主题切换（默认白天浅色）、Hero 悬停 3D 倾斜 + 光斑、KPI 数字平滑过渡。
(() => {
  const THEME_KEY = 'xm_theme';
  const prevNums = new Map();
  let lastRouteKey = '';

  function getTheme() {
    try {
      return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  }

  function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      if (bg) meta.setAttribute('content', bg);
    }
    return next;
  }

  function setTheme(theme) {
    const next = applyTheme(theme);
    try { localStorage.setItem(THEME_KEY, next); } catch { /* 忽略隐私模式 */ }
    return next;
  }

  function toggleTheme() {
    return setTheme(getTheme() === 'dark' ? 'light' : 'dark');
  }

  // 初始化默认浅色主题
  applyTheme(getTheme());

  // 3D 倾斜 + 光斑（仅在支持 hover 的精准指针设备 & 非减少动态效果时启用）
  const canHover = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (canHover && !reduceMotion) {
    let activeCard = null;
    let activeRect = null;
    let rafId = 0;
    let pendingEvent = null;

    const clearRect = () => { activeRect = null; };
    window.addEventListener('scroll', clearRect, { passive: true, capture: true });
    window.addEventListener('resize', clearRect, { passive: true });

    const flushTilt = () => {
      rafId = 0;
      const e = pendingEvent;
      if (!e || !activeCard || !activeCard.isConnected) return;
      const r = activeRect || (activeRect = activeCard.getBoundingClientRect());
      if (!r.width || !r.height) return;
      const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      activeCard.style.setProperty('--ry', `${((x - 0.5) * 7.5).toFixed(2)}deg`);
      activeCard.style.setProperty('--rx', `${((0.5 - y) * 7.5).toFixed(2)}deg`);
      activeCard.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
      activeCard.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
    };

    document.addEventListener('pointermove', (e) => {
      const card = e.target.closest?.('.fx-card');
      if (!card) {
        if (activeCard) {
          activeCard.style.setProperty('--rx', '0deg');
          activeCard.style.setProperty('--ry', '0deg');
          activeCard = null;
          activeRect = null;
        }
        return;
      }
      if (card.classList.contains('fx-enter')) {
        card.classList.remove('fx-enter');
        card.style.removeProperty('--enter-delay');
      }
      if (activeCard && activeCard !== card) {
        activeCard.style.setProperty('--rx', '0deg');
        activeCard.style.setProperty('--ry', '0deg');
        activeRect = null;
      }
      if (activeCard !== card) {
        activeCard = card;
        activeRect = card.getBoundingClientRect();
      }
      pendingEvent = e;
      if (!rafId) rafId = requestAnimationFrame(flushTilt);
    }, { passive: true });

    document.addEventListener('pointerout', (e) => {
      const card = e.target.closest?.('.fx-card');
      if (card && (!e.relatedTarget || !card.contains(e.relatedTarget))) {
        card.style.setProperty('--rx', '0deg');
        card.style.setProperty('--ry', '0deg');
        if (activeCard === card) {
          activeCard = null;
          activeRect = null;
        }
      }
    }, { passive: true });
  }

  // KPI 大数字平滑过渡（仅首次进入或值变化时滚动，避免轮询闪烁）
  function animateNumbers() {
    if (reduceMotion) return;
    document.querySelectorAll('[data-count-key][data-count-val]').forEach(el => {
      const key = el.dataset.countKey;
      const raw = Number(el.dataset.countVal);
      if (!Number.isFinite(raw)) return;
      const prefix = el.dataset.countPrefix || '';
      const suffix = el.dataset.countSuffix || '';
      const prev = prevNums.has(key) ? prevNums.get(key) : null;
      prevNums.set(key, raw);
      if (prev === raw) return;
      const from = prev == null ? 0 : prev;
      if (from === raw) return;
      const dur = 460;
      const t0 = performance.now();
      const step = (now) => {
        if (!el.isConnected) return;
        const p = Math.min(1, (now - t0) / dur);
        const eased = 1 - Math.pow(1 - p, 3);
        const cur = Math.round(from + (raw - from) * eased);
        const signed = prefix === '+' && cur > 0 ? `+${cur.toLocaleString('en-US')}` : `${prefix}${cur.toLocaleString('en-US')}`;
        el.textContent = `${signed}${suffix}`;
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  // 路由切换时给卡片施加克制的错峰入场
  function afterRender(routeKey = '') {
    animateNumbers();
    if (reduceMotion) return;
    if (routeKey && routeKey !== lastRouteKey) {
      lastRouteKey = routeKey;
      const cards = document.querySelectorAll('.fx-card');
      cards.forEach((c, idx) => {
        if (idx >= 12) return;
        const delay = idx * 26;
        c.style.setProperty('--enter-delay', `${delay}ms`);
        c.classList.add('fx-enter');
        const clear = () => {
          c.classList.remove('fx-enter');
          c.style.removeProperty('--enter-delay');
        };
        c.addEventListener('animationend', clear, { once: true });
        setTimeout(clear, delay + 420);
      });
    }
  }

  window.FX = { getTheme, setTheme, toggleTheme, afterRender };
})();
