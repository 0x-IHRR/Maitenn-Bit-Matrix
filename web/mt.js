// 从麦田 mt.js 复制的公共函数。导航是矩阵 / 流量 / 名单 / 系统。
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => n == null ? '–' : Math.round(n).toLocaleString('en-US');
const sgn = (n) => (n > 0 ? '+' : '') + fmt(n);
const pad = (n) => String(n).padStart(2, '0');
const pct = (a, b, d = 0) => b ? (a / b * 100).toFixed(d) + '%' : '–';
const sum = (arr, k) => arr.reduce((s, r) => s + (r[k] || 0), 0);
const PN = { bilibili: 'B站', douyin: '抖音', xhs: '小红书', channels: '视频号', youtube: 'YouTube', x: 'X', instagram: 'Instagram' };
const LOGO = { x: { d: 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z', bg: '#16161a', dark: 1 } };
const logo = (p) => { const l = LOGO[p]; if (!l) return ''; return `<span class="lg" style="--bg:${l.bg}">${l.img ? `<img src="${l.img}" alt="">` : `<svg viewBox="0 0 24 24">${l.stroke ? `<path d="${l.stroke}" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>` : `<path d="${l.d}" fill="#fff"/>`}</svg>`}</span>`; };
const safeUrl = (u) => { const s = String(u || '').trim(); return /^https?:\/\//i.test(s) ? esc(s) : ''; };
const shanghaiParts = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
const when = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  if (isNaN(date)) return esc(iso);
  const parts = shanghaiParts(date);
  const pick = (type) => parts.find(item => item.type === type).value;
  return `${Number(pick('month'))}/${Number(pick('day'))} ${pick('hour')}:${pick('minute')}`;
};
const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟前' : m < 1440 ? Math.round(m / 60) + ' 小时前' : Math.round(m / 1440) + ' 天前'; };
const chip = (t) => `<span class="st-chip ${esc(t.state)}"><i>${({ published: '✓', scheduled: '◷', awaiting_user: '!', filled: '!', failed: '✕', not_logged_in: '✕', running: '…', planned: '◌' })[t.state] || '○'}</i>${esc(t.stateCn)}</span>`;
const delta = (a, b) => { if (!b) return '<span style="color:var(--t3)">前 7 天没有数据</span>'; const p = (a - b) / b * 100; return `<span class="pill ${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '↑' : '↓'} ${Math.abs(p).toFixed(0)}%</span><span style="color:var(--t3)">较前 7 天 ${fmt(b)}</span>`; };
async function api(p) { const r = await fetch(p); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status); return r.json(); }
function toast(t, ms = 2600) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), ms); }
function healthLight(h) {
  const issues = h.issues || [];
  return issues.length ? `<a class="light ${issues.some(i => i.level === 'bad') ? 'bad' : 'warn'}" href="#/system">数据提醒 ${issues.length}</a>` : '';
}
function healthNotices(h) {
  const issues = h.issues || [];
  if (!issues.length) return '';
  return `<div class="panel" id="data-notices"><div class="ph"><h3>数据提醒</h3></div>${[['bad', '需处理', 'failed'], ['warn', '部分数据', 'awaiting_user']].map(([level, label, chipState]) => {
    const rows = issues.filter(i => i.level === level);
    return rows.length ? `<details ${level === 'bad' ? 'open' : ''}><summary><b>${label}</b><span>${rows.length} 项</span></summary>${rows.map(issue => `<div class="prow" role="${level === 'bad' ? 'alert' : 'status'}"><span class="st-chip ${chipState}"><i>${level === 'bad' ? '!' : 'i'}</i>${level === 'bad' ? '待处理' : '提示'}</span><span>${esc(issue.text)}</span></div>`).join('')}</details>` : '';
  }).join('')}</div>`;
}
function statusLights(O, mode = 'personal') {
  const runs = O.runs || [];
  const lastRun = runs[0] || null;
  const isRunning = Boolean(O.ops?.running);
  const runIso = lastRun?.finished_at || lastRun?.started_at || '';
  const shortRunTime = (() => {
    if (!runIso) return '';
    const d = new Date(runIso);
    if (isNaN(d)) return '';
    const nowP = shanghaiParts(new Date());
    const runP = shanghaiParts(d);
    const pick = (parts, t) => parts.find(i => i.type === t)?.value || '';
    const sameDay = pick(nowP, 'month') === pick(runP, 'month') && pick(nowP, 'day') === pick(runP, 'day');
    return sameDay ? `${pick(runP, 'hour')}:${pick(runP, 'minute')}` : when(runIso);
  })();
  const sched = O.syncSchedule || { matrix: ['09:30', '21:30'], benchmark: ['10:00'] };
  const schedHint = `每日定时采集：矩阵 ${(sched.matrix || []).join(' / ') || '未设'}${sched.benchmark?.length ? ` · 对标 ${sched.benchmark.join(' / ')}` : ''}`;
  const runState = isRunning
    ? ['ok', '采集中…', '后台正在执行只读采集，完成后页面将自动刷新']
    : !lastRun ? ['warn', '尚未采集', `采集通道待运行：尚未执行过采集任务\n${schedHint}`]
      : lastRun.status === 'ok' ? ['ok', `更新 ${shortRunTime || '正常'}`, `采集通道正常\n最近完成：${when(runIso)}（${ago(runIso)}）· 入库 ${lastRun.posts_kept ?? 0} 帖\n${schedHint}`]
        : lastRun.status === 'partial' ? ['warn', `更新 ${shortRunTime || '部分'}`, `采集通道部分完成\n最近运行：${when(runIso)}（${ago(runIso)}）${lastRun.note ? `\n说明：${lastRun.note}` : ''}\n${schedHint}`]
          : ['bad', `采集异常`, `采集通道异常\n最近失败：${when(runIso)}（${ago(runIso)}）${lastRun.note ? `\n原因：${lastRun.note}` : ''}\n${schedHint}`];

  if (mode === 'team') {
    const pool = O.observers || { mode: 'local_chrome', total: 0, readyCount: 0, items: [] };
    const expiredCount = (pool.items || []).filter(i => i.state === 'auth_expired').length;
    const poolCls = expiredCount > 0 ? 'bad' : (pool.mode === 'pool' && pool.readyCount === 0 ? 'warn' : 'ok');
    const poolText = expiredCount > 0
      ? `观察号过期 ${expiredCount}`
      : (pool.mode === 'pool' ? `观察号池 ${pool.readyCount}/${pool.total}` : '本机采集通道');
    const poolTip = expiredCount > 0
      ? `有 ${expiredCount} 个只读观察号会话已过期，请点击前往系统页更新 Cookie`
      : (pool.mode === 'pool' ? `多观察号轮询池已启用（可用 ${pool.readyCount} / 总 ${pool.total}）` : '当前使用本机 Chrome 登录会话；可在系统页添加观察号轮询池');
    return `<span class="light ok" data-tip="守护服务运行中&#10;本机常驻监控服务在线">守护服务</span>`
      + `<a class="light ${runState[0]}" href="#/system" data-tip="${esc(runState[2])}">${esc(runState[1])}</a>`
      + `<a class="light ${poolCls}" href="#/system" data-tip="${esc(poolTip)}">${esc(poolText)}</a>`;
  }

  const myRows = (O.matrixViews?.['7d']?.rows || O.matrix || []).filter(r => r.list === 'matrix');
  const total = myRows.length;
  let badCnt = 0;
  let warnCnt = 0;
  for (const r of myRows) {
    if (['dead', 'suspended', 'not_found'].includes(r.status) || (r.anomalies || []).some(a => a.level === 'bad')) badCnt += 1;
    else if ((r.anomalies || []).length > 0 || ['protected', 'posts_error', 'error'].includes(r.status)) warnCnt += 1;
  }
  const okCnt = Math.max(0, total - badCnt - warnCnt);
  const accCls = badCnt > 0 ? 'bad' : (warnCnt > 0 ? 'warn' : 'ok');
  const accText = total ? `账号健康 ${okCnt}/${total}` : '账号健康 –';
  const accTip = total
    ? `矩阵共 ${total} 个号\n正常：${okCnt} 个${warnCnt ? `\n预警：${warnCnt} 个` : ''}${badCnt ? `\n异常/不可见：${badCnt} 个` : ''}`
    : '还没有观察中的矩阵号';

  return `<span class="light ok" data-tip="守护服务运行中&#10;本机常驻监控服务在线">守护服务</span>`
    + `<a class="light ${runState[0]}" href="#/system" data-tip="${esc(runState[2])}">${esc(runState[1])}</a>`
    + `<a class="light ${accCls}" href="#/matrix" data-tip="${esc(accTip)}">${esc(accText)}</a>`
    + healthLight(O.health || {});
}
function topbar(O, on, mode = 'personal') {
  const now = new Date();
  const weekName = { Sun: '日', Mon: '一', Tue: '二', Wed: '三', Thu: '四', Fri: '五', Sat: '六' };
  const week = weekName[new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short' }).format(now)] || '';
  const parts = shanghaiParts(now);
  const pick = (type) => parts.find(item => item.type === type).value;
  const isTeam = mode === 'team';
  const nav = isTeam
    ? [
      ['#/team/overview', '总览', 'team-overview'],
      ['#/team/weekly', '周报', 'team-weekly'],
      ['#/team/rankings', '排行', 'team-rankings'],
      ['#/team/accounts', '团队名单', 'team-accounts'],
      ['#/system', '系统', 'system'],
    ]
    : [
      ['#/screen', '大屏', 'screen'],
      ['#/matrix', '矩阵', 'matrix'],
      ['#/traffic', '复盘', 'traffic'],
      ['#/calendar', '日历', 'calendar'],
      ['#/watchlist', '账号', 'watchlist'],
      ['#/system', '系统', 'system'],
    ];
  const logoHref = isTeam ? '#/team/overview' : '#/screen';
  const logoBadge = isTeam ? '<span class="ws-logo-tag">团队</span>' : '';
  const switcher = `<div class="ws-switch" role="group" aria-label="切换个人版或团队版">`
    + `<button type="button" class="${!isTeam ? 'on' : ''}" data-ws-mode="personal" title="切换到个人矩阵看板">个人</button>`
    + `<button type="button" class="${isTeam ? 'on' : ''}" data-ws-mode="team" title="切换到团队数据看板">团队</button>`
    + `</div>`;
  const unread = O.reminders?.unreadCount || 0;
  const bell = `<button class="bell-btn" id="bell-btn" type="button" title="定时工作提醒" aria-label="定时工作提醒"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>${unread > 0 ? `<span class="bell-dot">${unread > 9 ? '9+' : unread}</span>` : ''}</button>`;
  return `<div class="top"><a class="logo" href="${logoHref}">X 矩阵数据监控${logoBadge}</a><div class="nav">${nav.map(([href, text, key]) => `<a class="${key === on ? 'on' : ''}" href="${href}">${text}</a>`).join('')}</div>
    <div class="lights">${statusLights(O, mode)}</div>
    ${switcher}
    ${bell}
    <div class="clock"><small>${Number(pick('month'))}/${Number(pick('day'))} 周${week}</small>${pick('hour')}:${pick('minute')}</div>
    </div>`;
}
function niceMax(v) { const p = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1)))); const m = v / p; return (m <= 1 ? 1 : m <= 1.5 ? 1.5 : m <= 2 ? 2 : m <= 3 ? 3 : m <= 4 ? 4 : m <= 5 ? 5 : m <= 7.5 ? 7.5 : 10) * p; }
function drawCols(el, rows, unit = '') {
  const w = el.clientWidth, h = el.clientHeight; if (w < 60 || h < 60 || !rows.length) return;
  const L = 52, R = 6, T = 18, B = 20, n = rows.length, pw = w - L - R, ph = h - T - B, band = pw / n, bw = Math.min(24, Math.max(2, band - 4));
  const top = niceMax(Math.max(...rows.map(r => r.y), 1)), Y = (v) => T + ph - v / top * ph, id = 'g' + Math.random().toString(36).slice(2, 7);
  let s = `<svg width="${w}" height="${h}"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0071e3"/><stop offset="1" stop-color="#0071e3" stop-opacity=".45"/></linearGradient></defs>`;
  for (const t of [0, top / 2, top]) s += `<line x1="${L}" x2="${w - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="rgba(0,0,0,.07)"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${unit}${t >= 10000 ? t / 10000 + '万' : fmt(t)}</text>`;
  rows.forEach((r, i) => {
    const x = L + i * band + (band - bw) / 2, bh = r.y / top * ph, y = Y(r.y), rr = Math.min(5, bh, bw / 2);
    if (r.y > 0) s += `<path class="bar" style="animation-delay:${i * 14}ms" opacity="${i >= n - 7 ? 1 : .42}" d="M${x.toFixed(1)},${(T + ph).toFixed(1)} V${(y + rr).toFixed(1)} q0,${-rr} ${rr},${-rr} h${(bw - 2 * rr).toFixed(1)} q${rr},0 ${rr},${rr} V${(T + ph).toFixed(1)} Z" fill="url(#${id})"/>`;
    if ((i % 5 === 0 && n - 1 - i > 4) || i === n - 1) s += `<text x="${(x + bw / 2).toFixed(1)}" y="${h - 5}" text-anchor="${i === n - 1 ? 'end' : 'middle'}">${esc(r.x)}</text>`;
    s += `<rect x="${(L + i * band).toFixed(1)}" y="${T}" width="${band.toFixed(1)}" height="${ph}" fill="transparent" data-tip="${esc(r.x)}  ${unit}${fmt(r.y)}"/>`;
  });
  const mx = rows.reduce((a, r, i) => r.y > rows[a].y ? i : a, 0);
  if (rows[mx].y > 0) s += `<text x="${(L + mx * band + band / 2).toFixed(1)}" y="${Y(rows[mx].y) - 5}" text-anchor="middle" style="fill:var(--t1);font-weight:600">${unit}${fmt(rows[mx].y)}</text>`;
  el.innerHTML = s + '</svg>';
}
function drawLines(el, series) {
  const w = el.clientWidth, h = el.clientHeight; let all = series.flatMap(s => s.pts); if (w < 60 || h < 60) return;
  series = series.filter(s => s.pts.length >= 2); const span = all.length ? Math.max(...all.map(p => p[0])) - Math.min(...all.map(p => p[0])) : 0;
  if (!series.length || span < 3600e3) { el.innerHTML = ''; return; }
  all.length = 0; all.push(...series.flatMap(s => s.pts));
  const L = 52, R = 70, T = 14, B = 22, x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0])), top = niceMax(Math.max(...all.map(p => p[1]), 1));
  const X = (t) => L + (t - x0) / (x1 - x0) * (w - L - R), Y = (v) => T + (h - T - B) - v / top * (h - T - B);
  let s = `<svg width="${w}" height="${h}">`;
  for (const t of [0, top / 2, top]) s += `<line x1="${L}" x2="${w - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="rgba(42,54,200,.2)"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${t >= 10000 ? t / 10000 + '万' : fmt(t)}</text>`;
  series.forEach((sr, i) => { if (!sr.pts.length) return; const last = sr.pts[sr.pts.length - 1];
    const colorKey = Object.keys(PN).find(k => PN[k] === sr.name);
    const stroke = colorKey ? `var(--p-${colorKey})` : '#0071e3';
    s += `<polyline points="${sr.pts.map(p => X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join(' ')}" fill="none" stroke="${stroke}" stroke-opacity="1" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${X(last[0]).toFixed(1)}" cy="${Y(last[1]).toFixed(1)}" r="4" fill="${stroke}" stroke="#fff" stroke-width="2" data-tip="${esc(sr.name)}  ${fmt(last[1])}"/><text x="${(X(last[0]) + 8).toFixed(1)}" y="${(Y(last[1]) + 4).toFixed(1)}" style="fill:var(--t2)">${esc(sr.name)}</text>`; });
  const f = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:00`; };
  s += `<text x="${L}" y="${h - 5}">${f(x0)}</text><text x="${w - R}" y="${h - 5}" text-anchor="end">${f(x1)}</text>`;
  el.innerHTML = s + '</svg>';
}
(() => {
  const tip = document.createElement('div'); tip.id = 'tip'; document.addEventListener('DOMContentLoaded', () => document.body.append(tip));
  const hideTip = () => { tip.style.display = 'none'; };
  document.addEventListener('mousemove', (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t || !t.dataset.tip) { hideTip(); return; }
    const raw = t.dataset.tip;
    if (tip.dataset.last !== raw) {
      tip.dataset.last = raw;
      const lines = raw.split('\n').filter(l => l.length > 0);
      tip.classList.toggle('single', lines.length <= 1);
      tip.replaceChildren(...lines.map(line => {
        const row = document.createElement('div');
        row.className = 'tip-ln';
        row.textContent = line;
        return row;
      }));
    }
    tip.style.display = 'flex';
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const left = Math.max(8, Math.min(innerWidth - w - 10, e.clientX + 14));
    const top = e.clientY - h - 14 >= 8 ? e.clientY - h - 14 : Math.min(innerHeight - h - 10, e.clientY + 16);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  });
  addEventListener('scroll', hideTip, true);
  addEventListener('hashchange', hideTip);
})();
