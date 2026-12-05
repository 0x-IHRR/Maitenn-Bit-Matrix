// 团队模式专属前端模块：总览 / 周六→周五周报 / 周月排行 / 团队名单（模板导入导出、筛选分页、编辑、批量操作）。
(function () {
  function makeSlot() {
    return { loadedKey: '', pendingKey: '', reqSeq: 0, data: null, error: '' };
  }

  const state = {
    slots: {
      overview: makeSlot(),
      weekly: makeSlot(),
      rankings: makeSlot(),
      accounts: makeSlot(),
      member: makeSlot(),
      accountPosts: makeSlot(),
    },

    drawer: {
      open: false,
      view: 'member', // 'member' | 'account'
      owner: '',
      handle: '',
      range: 'this_week',
      week: '',
      month: '',
      postSort: 'time', // 'time' | 'impressions'
      ownersCache: [],
    },

    overviewRange: 'this_week',
    overviewTab: 'owner',
    overviewChartMetric: 'impressions',
    overviewFilterOwner: 'all',
    overviewFilterType: 'all',
    overviewFilterHealth: 'all',
    overviewSort: 'impressions',

    weeklyMode: 'last_full',
    weeklyStart: '',
    weeklyTab: 'owner',
    weeklyFilterOwner: 'all',
    weeklyFilterType: 'all',

    rankPeriod: 'week',
    rankKey: '',
    rankMetric: 'impressions',
    rankTab: 'owner',
    rankAccountType: 'all',

    acctOwner: 'all',
    acctType: 'all',
    acctHealth: 'all',
    acctSearch: '',
    acctPage: 1,
    acctSelected: new Set(),
    editingHandle: '',

    importOpen: false,
    importText: '',
    importPreview: null,
    addOpen: false,
    obsGuideOpen: false,
    obsLoginStatus: null,
    obsLoginPollTimer: null,
  };

  function parseCookieJsonText(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    try {
      const parsed = JSON.parse(s);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.cookies) ? parsed.cookies : []);
      let authToken = '';
      let ct0 = '';
      for (const item of list) {
        const name = String(item?.name || '').trim();
        const val = String(item?.value || '').trim();
        if (name === 'auth_token' && val) authToken = val;
        if (name === 'ct0' && val) ct0 = val;
      }
      if (authToken || ct0) return { authToken, ct0 };
    } catch { /* 非 JSON 继续尝试键值正则 */ }
    const mAuth = s.match(/auth_token["'\s:=]+([0-9a-fA-F]{20,})/);
    const mCt0 = s.match(/ct0["'\s:=]+([0-9a-fA-F]{20,})/);
    if (mAuth || mCt0) return { authToken: mAuth?.[1] || '', ct0: mCt0?.[1] || '' };
    return null;
  }

  function stopObsLoginPoll() {
    if (state.obsLoginPollTimer) {
      clearInterval(state.obsLoginPollTimer);
      state.obsLoginPollTimer = null;
    }
  }

  function startObsLoginPoll({ render, load }) {
    stopObsLoginPoll();
    state.obsLoginPollTimer = setInterval(async () => {
      try {
        const res = await api('/api/observers/login-status');
        if (!res?.login) return;
        state.obsLoginStatus = res.login;
        if (res.login.state !== 'waiting') {
          stopObsLoginPoll();
          if (res.login.state === 'captured') {
            toast(res.login.message || '已自动获取观察号凭证');
            await load();
            return;
          }
          if (res.login.message) toast(res.login.message);
          render();
        }
      } catch { /* 静默重试 */ }
    }, 2000);
  }

  function invalidate() {
    for (const [name, slot] of Object.entries(state.slots)) {
      slot.loadedKey = '';
      slot.error = '';
      // 保留正在打开的抽屉在途请求，避免探活轮询丢弃抽屉回包导致永久加载态
      if (state.drawer.open && (name === 'member' || name === 'accountPosts')) continue;
      slot.reqSeq += 1;
      slot.pendingKey = '';
    }
    if (state.drawer.open) syncDrawer();
  }

  function cancelPending() {
    stopObsLoginPoll();
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    for (const slot of Object.values(state.slots)) {
      slot.reqSeq += 1;
      slot.pendingKey = '';
    }
  }

  function hasUnsavedForm() {
    return Boolean(state.addOpen || state.editingHandle || state.importOpen || state.acctSelected.size > 0);
  }

  function hasPendingProbe() {
    const rows = state.slots.accounts.data?.rows || [];
    return rows.some(r => r.status === 'checking');
  }

  // 统一数据加载器：reqSeq 严格防 A->B->A 竞态，失败回滚键并展示可重试错误
  function loadSlot(name, key, url, rerender) {
    const slot = state.slots[name];
    if (slot.loadedKey === key && slot.data) {
      slot.error = '';
      return slot;
    }
    if (slot.pendingKey === key) return slot;
    const seq = ++slot.reqSeq;
    slot.pendingKey = key;
    slot.error = '';
    api(url)
      .then(data => {
        if (slot.reqSeq !== seq || slot.pendingKey !== key) return;
        slot.data = data;
        slot.loadedKey = key;
        slot.pendingKey = '';
        slot.error = '';
        rerender();
      })
      .catch(err => {
        if (slot.reqSeq !== seq || slot.pendingKey !== key) return;
        slot.pendingKey = '';
        slot.error = err?.message || '加载失败';
        toast(`加载失败：${slot.error}`);
        rerender();
      });
    return slot;
  }

  function renderSlotFallback(slot, slotName, loadingText) {
    if (slot.error) {
      return `<div class="panel"><div class="empty" style="height:26vh;flex-direction:column;gap:10px">
        <div style="color:var(--crit)">加载失败：${esc(slot.error)}</div>
        <button type="button" class="btn pri" data-tm-retry="${esc(slotName)}">重新加载</button>
      </div></div>`;
    }
    return `<div class="panel"><div class="empty" style="height:28vh">${esc(loadingText)}</div></div>`;
  }

  function numText(v, empty = '–') {
    if (v == null || !Number.isFinite(Number(v))) return `<span style="color:var(--t3)">${esc(empty)}</span>`;
    return Number(v).toLocaleString('zh-CN');
  }

  function growthHtml(v) {
    if (v == null || !Number.isFinite(Number(v))) return '<span style="color:var(--t3)">未获取</span>';
    const n = Number(v);
    if (n === 0) return '<span style="color:var(--t2)">0</span>';
    const cls = n > 0 ? 'var(--good)' : 'var(--crit)';
    return `<b style="color:${cls}">${n > 0 ? '+' : ''}${n.toLocaleString('zh-CN')}</b>`;
  }

  function momChip(mom, { showDelta = false } = {}) {
    if (!mom) return '';
    const deltaStr = mom.delta != null && Number.isFinite(mom.delta)
      ? `${mom.delta > 0 ? '+' : ''}${Number(mom.delta).toLocaleString('zh-CN')}`
      : '';
    const tipText = `上期：${mom.previous == null ? '无数据' : Number(mom.previous).toLocaleString('zh-CN')}${deltaStr ? ` · 差值 ${deltaStr}` : ''}`;
    if (mom.pct != null && Number.isFinite(mom.pct)) {
      const p = Number(mom.pct);
      const cls = p > 0 ? 'up' : (p < 0 ? 'down' : 'flat');
      const arrow = p > 0 ? '↑' : (p < 0 ? '↓' : '→');
      const label = showDelta && deltaStr ? `${arrow} ${Math.abs(p)}% (${deltaStr})` : `${arrow} ${Math.abs(p)}%`;
      return `<span class="tm-mom-chip ${cls}" data-tip="${esc(tipText)}">${esc(label)}</span>`;
    }
    if ((mom.previous == null || mom.previous === 0) && (mom.current || 0) > 0) {
      return `<span class="tm-mom-chip flat" data-tip="${esc(tipText)}">新起量</span>`;
    }
    if (showDelta && deltaStr) {
      return `<span class="tm-mom-chip flat" data-tip="${esc(tipText)}">${esc(deltaStr)}</span>`;
    }
    return '';
  }

  function rankDeltaBadge(delta, prevRank) {
    if (prevRank == null || delta == null) return '<span class="tm-rdelta new">新上榜</span>';
    if (delta > 0) return `<span class="tm-rdelta up">↑ ${delta}</span>`;
    if (delta < 0) return `<span class="tm-rdelta down">↓ ${Math.abs(delta)}</span>`;
    return '<span class="tm-rdelta flat">持平</span>';
  }

  function healthChip(row) {
    if (row.status === 'checking') {
      return `<span class="st-chip running" data-tip="正在后台核验账号状态与粉丝数…"><i class="spin-dot"></i>检测中…</span>`;
    }
    const map = {
      active: ['published', ico('check', { size: 11, stroke: 2.3 }), '正常运营'],
      warming: ['scheduled', ico('sprout', { size: 11 }), '养号中'],
      frozen: ['failed', ico('x', { size: 11, stroke: 2.3 }), '冻结'],
      abnormal: ['awaiting_user', ico('triangle-alert', { size: 11 }), '异常预警'],
      inactive: ['idle', ico('pause', { size: 10 }), row.healthLabel || '已暂搁'],
    };
    const [cls, icon, label] = map[row.health] || ['idle', '?', row.healthLabel || '未知'];
    const tip = (row.healthReasons && row.healthReasons.length)
      ? ` data-tip="${esc(row.healthReasons.join(' · '))}"`
      : '';
    return `<span class="st-chip ${cls}"${tip}><i>${icon}</i>${esc(label)}</span>`;
  }

  function metricLabel(metric) {
    return {
      impressions: '总曝光',
      followerGrowth: '净涨粉',
      postsCount: '发布条数',
      avgImpressions: '单号均曝光',
    }[metric] || '总曝光';
  }

  function formatMetricValue(metric, val) {
    if (val == null || !Number.isFinite(Number(val))) return '未获取';
    const n = Number(val);
    if (metric === 'followerGrowth') return `${n > 0 ? '+' : ''}${n.toLocaleString('zh-CN')}`;
    if (metric === 'postsCount') return `${n.toLocaleString('zh-CN')} 帖`;
    return n.toLocaleString('zh-CN');
  }

  function exportUrl() {
    const p = new URLSearchParams();
    if (state.acctOwner && state.acctOwner !== 'all') p.set('owner', state.acctOwner);
    if (state.acctType && state.acctType !== 'all') p.set('accountType', state.acctType);
    if (state.acctHealth && state.acctHealth !== 'all') p.set('health', state.acctHealth);
    if (state.acctSearch.trim()) p.set('search', state.acctSearch.trim());
    const qs = p.toString();
    return `/api/team/export.csv${qs ? `?${qs}` : ''}`;
  }

  function ctxDataAttrs(ctx = {}) {
    const parts = [];
    if (ctx.range) parts.push(`data-tm-ctx-range="${esc(ctx.range)}"`);
    if (ctx.week) parts.push(`data-tm-ctx-week="${esc(ctx.week)}"`);
    if (ctx.month) parts.push(`data-tm-ctx-month="${esc(ctx.month)}"`);
    return parts.length ? ` ${parts.join(' ')}` : '';
  }

  function ownerLink(owner, ctx = {}, extraClass = '') {
    const name = String(owner || '').trim();
    if (!name) return '<span style="color:var(--t3)">–</span>';
    return `<button type="button" class="tm-owner-link${extraClass ? ` ${extraClass}` : ''}" data-tm-open-member="${esc(name)}"${ctxDataAttrs(ctx)} title="点击右侧滑出成员详情">${esc(name)}<i>›</i></button>`;
  }

  function accountLinkCell(a, extraBadge = '', ctx = {}) {
    const title = esc(a.displayName || `@${a.handle}`);
    const xUrl = `https://x.com/${encodeURIComponent(a.handle)}`;
    const ownerAttr = a.owner ? ` data-tm-acct-owner="${esc(a.owner)}"` : '';
    return `<div class="tm-acct-cell"><button type="button" class="tm-acct-btn" data-tm-open-account="${esc(a.handle)}"${ownerAttr}${ctxDataAttrs(ctx)} title="点击查看该账号公开帖子与数据"><b>${title}</b></button><a class="tm-ext-a" href="${xUrl}" target="_blank" rel="noopener noreferrer" title="打开 X 主页">↗</a></div><div class="fine">@${esc(a.handle)}${extraBadge}</div>`;
  }

  function formatPostTime(isoStr) {
    const ms = Date.parse(isoStr || '');
    if (!Number.isFinite(ms)) return '时间未知';
    const d = new Date(ms);
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    }).formatToParts(d);
    const pick = (type) => parts.find(p => p.type === type)?.value || '';
    const wkMap = { Mon: '周一', Tue: '周二', Wed: '周三', Thu: '周四', Fri: '周五', Sat: '周六', Sun: '周日' };
    const wk = wkMap[pick('weekday')] || '';
    return `${Number(pick('month'))}/${Number(pick('day'))}${wk ? ` ${wk}` : ''} ${pick('hour')}:${pick('minute')}`;
  }

  function postKindLabel(kind) {
    return { original: '原创', quote: '引用', self_reply: '串推' }[kind] || '发帖';
  }

  const CHART_PALETTE = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)', 'var(--c7)', 'var(--c8)'];
  let svgUid = 0;

  function compactNum(v) {
    if (v == null || !Number.isFinite(Number(v))) return '–';
    const n = Number(v);
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 100000000) return `${sign}${(abs / 100000000).toFixed(1)}亿`;
    if (abs >= 10000) return `${sign}${(abs / 10000).toFixed(abs >= 100000 ? 0 : 1)}万`;
    if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}k`;
    return String(Math.round(n));
  }

  function niceMax(raw) {
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) return 4;
    const exp = Math.floor(Math.log10(v));
    const base = 10 ** exp;
    const norm = v / base;
    const step = norm <= 1 ? 1 : (norm <= 2 ? 2 : (norm <= 5 ? 5 : 10));
    return step * base;
  }

  // 最大余数法分配四舍五入百分比，确保各分桶之和严格等于 100% 且永不超 100%
  function allocateRoundedPcts(counts, total, decimals = 1) {
    const scale = 10 ** decimals;
    const targetUnits = 100 * scale;
    if (!total || total <= 0) return counts.map(() => 0);
    const exact = counts.map(c => (Math.max(0, Number(c) || 0) / total) * targetUnits);
    const floors = exact.map(v => Math.floor(v));
    let rem = targetUnits - floors.reduce((a, b) => a + b, 0);
    const order = exact
      .map((v, idx) => ({ idx, frac: v - floors[idx], raw: counts[idx] || 0 }))
      .filter(x => x.raw > 0)
      .sort((a, b) => b.frac - a.frac || b.raw - a.raw);
    for (let i = 0; i < order.length && rem > 0; i += 1) {
      floors[order[i].idx] += 1;
      rem -= 1;
    }
    return floors.map(u => u / scale);
  }

  // 生成独立几何弧段 <path>，避免叠加 <circle stroke-dasharray> 的全圆命中遮挡问题
  function donutArcPath(cx, cy, r, startDeg, endDeg) {
    const span = endDeg - startDeg;
    const toPt = (deg) => {
      const rad = ((deg - 90) * Math.PI) / 180;
      return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
    };
    if (span >= 359.9) {
      const [x1, y1] = toPt(startDeg);
      const [x2, y2] = toPt(startDeg + 180);
      return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 1 1 ${x2.toFixed(2)} ${y2.toFixed(2)} A ${r} ${r} 0 1 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
    }
    const [x1, y1] = toPt(startDeg);
    const [x2, y2] = toPt(endDeg);
    const largeArc = span > 180 ? 1 : 0;
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  }

  function renderTrendChart(trend, title = '组内日曝光与发帖走势') {
    const list = Array.isArray(trend) ? trend : [];
    const hasAnyPosts = list.some(d => (d.postsCount || 0) > 0);
    const hasAnyImp = list.some(d => d.impressions != null && d.impressions > 0);
    const missingImpOnly = hasAnyPosts && !hasAnyImp && list.some(d => (d.postsCount || 0) > 0 && d.impressions == null);

    if (!list.length || (!hasAnyPosts && !hasAnyImp)) {
      return `<div class="panel tm-chart-card"><div class="ph"><h3>${esc(title)}</h3></div><div class="empty empty-rich" style="height:210px">${ico('chart-no-axes-column', { size: 30, cls: 'empty-ico' })}<span>当前窗口暂无发帖与曝光记录</span></div></div>`;
    }

    const rawMaxImp = Math.max(...list.map(d => (d.impressions != null && d.impressions > 0 ? d.impressions : 0)), 0);
    const maxImp = hasAnyImp ? niceMax(rawMaxImp) : 4;
    const rawMaxPosts = Math.max(...list.map(d => d.postsCount || 0), 0);
    const maxPosts = Math.max(2, Math.ceil(rawMaxPosts / 2) * 2);
    const peak = hasAnyImp
      ? list.reduce((best, cur) => ((cur.impressions ?? -1) > (best?.impressions ?? -1) ? cur : best), null)
      : null;
    const totalDays = list.length;
    const gradId = `tmBarGrad_${++svgUid}`;

    const W = 620;
    const H = 212;
    const padL = hasAnyImp ? 46 : 20;
    const padR = 40;
    const padT = 18;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = plotW / Math.max(totalDays, 1);
    const barW = Math.max(4, Math.min(28, step * 0.56));
    const labelEvery = totalDays <= 8 ? 1 : Math.ceil(totalDays / 7);
    const minEndGap = Math.max(2, Math.floor(labelEvery * 0.6));

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map(r => {
      const y = (padT + plotH * (1 - r)).toFixed(1);
      const val = r === 0 ? '0' : compactNum(maxImp * r);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border-1)" stroke-dasharray="${r === 0 ? '' : '3 3'}"/>
        ${hasAnyImp ? `<text x="${padL - 6}" y="${Number(y) + 3.5}" text-anchor="end" style="font-size:10.5px;fill:var(--text-4)">${esc(val)}</text>` : ''}`;
    }).join('');

    const rightRatios = maxPosts <= 2 ? [0, 1] : [0, 0.5, 1];
    const rightTicks = rightRatios.map(r => {
      const y = (padT + plotH * (1 - r)).toFixed(1);
      const val = Math.round(maxPosts * r);
      return `<text x="${W - padR + 6}" y="${Number(y) + 3.5}" text-anchor="start" style="font-size:10px;fill:var(--warning)">${val}帖</text>`;
    }).join('');

    const linePts = [];
    const cols = list.map((d, idx) => {
      const cx = padL + step * idx + step / 2;
      const impVal = d.impressions != null && d.impressions > 0 ? d.impressions : 0;
      const barH = hasAnyImp && impVal > 0 ? Math.max(3, (impVal / maxImp) * plotH) : 0;
      const barY = padT + plotH - barH;
      const postY = padT + plotH - ((d.postsCount || 0) / maxPosts) * plotH;
      linePts.push([cx, postY, d]);

      const isEnd = idx === totalDays - 1;
      const nearEnd = !isEnd && (totalDays - 1 - idx) < minEndGap && labelEvery > 1;
      const showX = idx === 0 || isEnd || (!nearEnd && idx % labelEvery === 0);
      const avgPerPost = d.postsCount > 0 && d.impressions != null ? Math.round(d.impressions / d.postsCount) : null;
      const tip = [
        `${d.date}（${d.label}）`,
        `当日总曝光：${d.impressions == null ? '未获取' : Number(d.impressions).toLocaleString('zh-CN')}`,
        `当日发帖：${d.postsCount} 帖 · 活跃账号 ${d.activeAccounts || 0} 个`,
        avgPerPost != null ? `单帖均播：${avgPerPost.toLocaleString('zh-CN')}` : '',
      ].filter(Boolean).join('\n');

      const colX = (padL + step * idx).toFixed(1);
      return `<g class="trend-col" data-tip="${esc(tip)}">
        <rect class="trend-bg" x="${colX}" y="${padT}" width="${step.toFixed(1)}" height="${plotH}" fill="transparent" rx="4"/>
        ${barH > 0 ? `<rect class="trend-bar" x="${(cx - barW / 2).toFixed(1)}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="${Math.min(6, barW / 2).toFixed(1)}" fill="url(#${gradId})" opacity="0.88"/>` : ''}
        ${showX ? `<text x="${cx.toFixed(1)}" y="${H - 9}" text-anchor="middle" style="font-size:10.5px;fill:var(--t3)">${esc(d.label)}</text>` : ''}
      </g>`;
    }).join('');

    const pathD = linePts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const dots = linePts.map(([x, y]) => {
      const r = totalDays > 16 ? 2.6 : 3.6;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="var(--surface-1)" stroke="var(--warning)" stroke-width="2" pointer-events="none"/>`;
    }).join('');

    const statusBadge = peak && (peak.impressions || 0) > 0
      ? `<span class="mpill ok">峰值 ${esc(peak.label)} · ${esc(compactNum(peak.impressions))}</span>`
      : (missingImpOnly ? `<span class="mpill warn">曝光未获取 · 仅展示发帖曲线</span>` : '');

    return `<div class="panel tm-chart-card">
      <div class="ph">
        <h3>${esc(title)}</h3>
        <span class="note tm-chart-leg">
          ${statusBadge}
          ${hasAnyImp ? '<span><i style="background:var(--accent)"></i>总曝光</span>' : ''}
          <span><i style="background:var(--warning)"></i>发帖数</span>
        </span>
      </div>
      <div class="pb tm-svg-wrap">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="组内日曝光与发帖走势图">
          <defs>
            <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent)"/>
              <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.52"/>
            </linearGradient>
          </defs>
          ${gridLines}
          ${rightTicks}
          ${cols}
          ${linePts.length > 1 ? `<path d="${pathD}" fill="none" stroke="var(--warning)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>` : ''}
          ${dots}
        </svg>
      </div>
    </div>`;
  }

  function renderTypeDonut(byType, totalImpressions) {
    const list = Array.isArray(byType) ? byType : [];
    const totalImp = list.reduce((sum, item) => sum + (item.impressions != null && item.impressions > 0 ? item.impressions : 0), 0);
    if (!list.length || totalImp <= 0) {
      const emptyMsg = !list.length
        ? '暂无账号类型数据'
        : (totalImpressions == null ? '当前窗口曝光尚未获取，暂不绘制占比圆环' : '当前窗口各赛道曝光为 0，暂无占比分布');
      return `<div class="panel tm-chart-card"><div class="ph"><h3>账号类型曝光占比</h3><span class="note">共 ${list.length} 类赛道</span></div><div class="empty empty-rich" style="height:210px">${ico('chart-no-axes-column', { size: 30, cls: 'empty-ico' })}<span>${esc(emptyMsg)}</span></div></div>`;
    }

    const r = 56;
    const cx = 74;
    const cy = 74;
    const rawImps = list.map(item => (item.impressions != null && item.impressions > 0 ? item.impressions : 0));
    const pcts = allocateRoundedPcts(rawImps, totalImp, 1);
    const nonZeroCount = rawImps.filter(v => v > 0).length;
    const gapDeg = nonZeroCount > 1 ? 1.8 : 0;

    let accDeg = 0;
    const slices = list.map((item, idx) => {
      const color = CHART_PALETTE[idx % CHART_PALETTE.length];
      const imp = rawImps[idx];
      const pct = pcts[idx];
      const sweep = (imp / totalImp) * 360;
      const startDeg = accDeg + (sweep > gapDeg ? gapDeg / 2 : 0);
      const endDeg = accDeg + sweep - (sweep > gapDeg ? gapDeg / 2 : 0);
      accDeg += sweep;
      const pathD = imp > 0 && endDeg > startDeg ? donutArcPath(cx, cy, r, startDeg, endDeg) : '';
      const tip = [
        `${item.accountType}（占比 ${pct.toFixed(1)}%）`,
        `总曝光：${item.impressions == null ? '未获取' : Number(item.impressions).toLocaleString('zh-CN')} · 单号均播：${item.avgImpressions == null ? '–' : Number(item.avgImpressions).toLocaleString('zh-CN')}`,
        `账号 ${item.totalAccounts} 个（正常 ${item.activeCount} / 冻结 ${item.frozenCount}）· 发帖 ${item.postsCount} 帖`,
        `净涨粉：${item.followerGrowth == null ? '未获取' : (item.followerGrowth > 0 ? '+' : '') + Number(item.followerGrowth).toLocaleString('zh-CN')}`,
      ].join('\n');
      return { item, color, pct, pathD, tip };
    });

    const arcs = slices
      .filter(s => s.pathD)
      .map(s => `<path d="${s.pathD}" fill="none" stroke="${s.color}" stroke-width="20" stroke-linecap="butt" class="tm-donut-arc" data-tip="${esc(s.tip)}"/>`)
      .join('');

    const legend = slices.map(s => `<div class="donut-item" data-tip="${esc(s.tip)}">
      <div class="d-l">
        <i style="background:${s.color}"></i>
        <b>${esc(s.item.accountType)}</b>
        <span class="fine" style="margin:0">${s.item.totalAccounts}号${s.item.frozenCount ? ` · <span style="color:var(--crit)">冻${s.item.frozenCount}</span>` : ''}</span>
      </div>
      <div class="d-r"><b>${s.pct.toFixed(1)}%</b> · ${esc(compactNum(s.item.impressions))}</div>
    </div>`).join('');

    const centerVal = totalImpressions == null ? compactNum(totalImp) : compactNum(totalImpressions);
    return `<div class="panel tm-chart-card">
      <div class="ph">
        <h3>账号类型曝光占比</h3>
        <span class="note">共 ${list.length} 类赛道</span>
      </div>
      <div class="pb" style="display:flex;align-items:center">
        <div class="donut-wrap" style="width:100%">
          <svg viewBox="0 0 148 148" width="148" height="148" style="flex:none" role="img" aria-label="账号类型曝光占比环形图">
            <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(15,23,42,.06)" stroke-width="20"/>
            ${arcs}
            <text x="${cx}" y="${cy - 4}" text-anchor="middle" style="font-size:18px;font-weight:700;fill:var(--t1)">${esc(centerVal)}</text>
            <text x="${cx}" y="${cy + 14}" text-anchor="middle" style="font-size:11px;fill:var(--t3)">总曝光</text>
          </svg>
          <div class="donut-leg">${legend}</div>
        </div>
      </div>
    </div>`;
  }

  function renderOwnerBarChart(byOwner, metric, ctx = {}) {
    const list = Array.isArray(byOwner) ? byOwner : [];
    const safeMetric = ['impressions', 'avgImpressions', 'followerGrowth', 'postsCount'].includes(metric) ? metric : 'impressions';
    const metricBtns = [
      ['impressions', '总曝光'],
      ['avgImpressions', '单号均播'],
      ['followerGrowth', '净涨粉'],
      ['postsCount', '发帖数'],
    ].map(([k, lab]) => `<button type="button" class="${safeMetric === k ? 'on' : ''}" data-tm-ov-cm="${k}">${lab}</button>`).join('');

    if (!list.length) {
      return `<div class="panel tm-chart-card"><div class="ph"><h3>成员产出对比</h3></div><div class="empty" style="height:200px">暂无成员数据</div></div>`;
    }

    const sorted = [...list].sort((a, b) => (b[safeMetric] ?? -1e15) - (a[safeMetric] ?? -1e15));
    const shown = sorted.slice(0, 8);
    const maxAbs = Math.max(...shown.map(r => Math.abs(r[safeMetric] ?? 0)), 1);
    const sumPos = sorted.reduce((acc, r) => acc + ((r[safeMetric] != null && r[safeMetric] > 0) ? r[safeMetric] : 0), 0);

    const bars = shown.map((r, idx) => {
      const val = r[safeMetric];
      const isNeg = val != null && val < 0;
      const pctWidth = val == null ? 0 : Math.max(val === 0 ? 0 : 4, Math.min(100, (Math.abs(val) / maxAbs) * 100));
      const share = (safeMetric === 'impressions' || safeMetric === 'postsCount') && sumPos > 0 && val != null && val > 0
        ? ` (${((val / sumPos) * 100).toFixed(1)}%)`
        : (isNeg ? ' (掉粉)' : '');
      const color = isNeg ? 'var(--danger)' : CHART_PALETTE[idx % CHART_PALETTE.length];
      const valText = val == null
        ? '未获取'
        : (safeMetric === 'followerGrowth'
          ? `${val > 0 ? '+' : ''}${Number(val).toLocaleString('zh-CN')}`
          : (safeMetric === 'postsCount' ? `${Number(val).toLocaleString('zh-CN')} 帖` : compactNum(val)));
      const tip = [
        `${r.owner} · #${idx + 1}（点击查看成员详情）`,
        `总曝光：${r.impressions == null ? '未获取' : Number(r.impressions).toLocaleString('zh-CN')} · 单号均播：${r.avgImpressions == null ? '–' : Number(r.avgImpressions).toLocaleString('zh-CN')}`,
        `净涨粉：${r.followerGrowth == null ? '未获取' : (r.followerGrowth > 0 ? '+' : '') + Number(r.followerGrowth).toLocaleString('zh-CN')} · 发帖：${Number(r.postsCount || 0).toLocaleString('zh-CN')} 帖`,
        `在管账号：${r.totalAccounts} 个（正常 ${r.activeCount} / 养号 ${r.warmingCount} / 冻结 ${r.frozenCount}）`,
      ].join('\n');
      return `<div class="tm-hbar-row clickable" data-tm-open-member="${esc(r.owner)}"${ctxDataAttrs(ctx)} data-tip="${esc(tip)}">
        <div class="tm-hbar-hd">
          <span class="tm-hbar-name"><i class="tm-rk-dot ${idx < 3 ? `top${idx + 1}` : ''}">${idx + 1}</i><b>${esc(r.owner)}</b><small>${r.totalAccounts}号${r.frozenCount ? ` · 冻${r.frozenCount}` : ''}</small></span>
          <span class="tm-hbar-val" style="${isNeg ? 'color:var(--crit)' : ''}"><b>${esc(valText)}</b><small>${esc(share)}</small></span>
        </div>
        <div class="tm-hbar-track"><i style="width:${pctWidth.toFixed(1)}%;background:${color}"></i></div>
      </div>`;
    }).join('');

    return `<div class="panel tm-chart-card">
      <div class="ph">
        <h3>成员产出对比</h3>
        <div class="note"><div class="seg-mini">${metricBtns}</div></div>
      </div>
      <div class="pb tm-hbar-list">${bars}${sorted.length > 8 ? `<div class="fine" style="margin:6px 0 0">当前展示前 8 位成员（共 ${sorted.length} 人）</div>` : ''}</div>
    </div>`;
  }

  function renderHealthChart(summary, byOwner, ctx = {}) {
    const s = summary || {};
    const total = s.totalAccounts || 0;
    const active = s.activeCount || 0;
    const warming = s.warmingCount || 0;
    const frozen = s.frozenCount || 0;
    const abnormalOnly = Math.max(0, total - active - warming - frozen);
    const warmingWithAbn = Math.max(0, (s.abnormalCount || 0) - abnormalOnly);

    const segs = [
      { key: 'active', label: '正常运营', count: active, color: 'var(--success)' },
      { key: 'warming', label: '养号中', count: warming, color: 'var(--accent)' },
      { key: 'abnormal', label: '异常预警', count: abnormalOnly, color: 'var(--warning)' },
      { key: 'frozen', label: '冻结封禁', count: frozen, color: 'var(--danger)' },
    ];
    const segPcts = allocateRoundedPcts(segs.map(x => x.count), total, 1);
    const segWidths = allocateRoundedPcts(segs.map(x => x.count), total, 2);

    const segBar = total > 0
      ? `<div class="tm-seg-bar">${segs.map((x, idx) => (x.count > 0
        ? `<i style="width:${segWidths[idx].toFixed(2)}%;background:${x.color}" data-tip="${esc(`${x.label}：${x.count} 个（占比 ${segPcts[idx].toFixed(1)}%）`)}"></i>`
        : '')).join('')}</div>`
      : `<div class="tm-seg-bar"></div>`;

    const segLegend = `<div class="tm-health-leg">${segs.map((x, idx) => `<div class="tm-hl-item"><i style="background:${x.color}"></i><span>${esc(x.label)}</span><b>${x.count}</b><small>${segPcts[idx].toFixed(1)}%</small></div>`).join('')}</div>${warmingWithAbn > 0 ? `<div class="fine" style="margin:-8px 0 10px">注：养号中另有 ${warmingWithAbn} 个号存在搜索限流/异常预警</div>` : ''}`;

    const ownerSorted = [...(byOwner || [])]
      .sort((a, b) => (b.frozenCount + b.abnormalCount) - (a.frozenCount + a.abnormalCount) || b.totalAccounts - a.totalAccounts);
    const ownerRows = ownerSorted
      .slice(0, 7)
      .map(o => {
        const t = o.totalAccounts || 1;
        const abn = Math.max(0, t - (o.activeCount || 0) - (o.warmingCount || 0) - (o.frozenCount || 0));
        const oCounts = [o.activeCount || 0, o.warmingCount || 0, abn, o.frozenCount || 0];
        const oColors = ['var(--success)', 'var(--accent)', 'var(--warning)', 'var(--danger)'];
        const oWidths = allocateRoundedPcts(oCounts, t, 2);
        const parts = oCounts.map((c, idx) => (c > 0 ? `<i style="width:${oWidths[idx].toFixed(2)}%;background:${oColors[idx]}"></i>` : '')).join('');
        const tip = `${o.owner}（共 ${o.totalAccounts} 个号 · 点击看详情）\n正常 ${o.activeCount} · 养号 ${o.warmingCount} · 异常 ${o.abnormalCount} · 冻结 ${o.frozenCount}（冻结率 ${o.frozenRate}%）`;
        const riskTag = o.frozenCount > 0
          ? `<span style="color:var(--crit);font-weight:600">冻 ${o.frozenCount}</span>`
          : (o.abnormalCount > 0 ? `<span style="color:var(--warn);font-weight:600">异 ${o.abnormalCount}</span>` : `<span style="color:var(--good)">全健康</span>`);
        return `<div class="tm-hl-owner clickable" data-tm-open-member="${esc(o.owner)}"${ctxDataAttrs(ctx)} data-tip="${esc(tip)}">
          <span class="tm-hlo-name">${esc(o.owner)}</span>
          <div class="tm-hlo-bar">${parts}</div>
          <span class="tm-hlo-stat">${riskTag} · ${o.totalAccounts}号</span>
        </div>`;
      }).join('');

    return `<div class="panel tm-chart-card">
      <div class="ph">
        <h3>账号健康结构与成员分布</h3>
        <span class="note">正常率 ${s.activeRate ?? 0}% · 冻结率 ${s.frozenRate ?? 0}%</span>
      </div>
      <div class="pb">
        ${segBar}
        ${segLegend}
        <div class="tm-hl-owners">${ownerRows || '<div class="empty" style="height:110px">暂无账号健康数据</div>'}</div>
        ${ownerSorted.length > 7 ? `<div class="fine" style="margin:6px 0 0">按风险优先展示前 7 位成员（共 ${ownerSorted.length} 人）</div>` : ''}
      </div>
    </div>`;
  }

  function renderPodium(d, ctx = {}) {
    const tab = state.rankTab;
    const sourceList = tab === 'account'
      ? (d.accountRanking || [])
      : (tab === 'type' ? (d.typeRanking || []) : (d.ownerRanking || []));
    const top3 = sourceList.slice(0, 3);
    if (!top3.length) return '';

    const activeMetric = (tab === 'account' && d.metric === 'avgImpressions') ? 'impressions' : d.metric;
    const crownSvg = `<svg class="tm-crown" viewBox="0 0 28 22" width="22" height="18" aria-hidden="true"><path d="M2.5 18L4.5 6.5L10.2 11.5L14 3.5L17.8 11.5L23.5 6.5L25.5 18H2.5Z" fill="var(--warning)" stroke="var(--warning-text)" stroke-width="1.5" stroke-linejoin="round"/><circle cx="14" cy="2.6" r="1.8" fill="var(--warning)"/><circle cx="4.2" cy="5.5" r="1.5" fill="var(--warning)"/><circle cx="23.8" cy="5.5" r="1.5" fill="var(--warning)"/></svg>`;

    const buildCard = (r, pos) => {
      const isChamp = pos === 1;
      const medalLabel = pos === 1 ? '冠军 · TOP 1' : (pos === 2 ? '亚军 · TOP 2' : '季军 · TOP 3');
      const pedestalTag = pos === 1 ? 'CHAMPION' : (pos === 2 ? '2ND' : '3RD');
      let titleHtml = '';
      let subHtml = '';
      let cardAction = '';
      if (tab === 'account') {
        cardAction = ` data-tm-open-account="${esc(r.handle)}" data-tm-acct-owner="${esc(r.owner || '')}"${ctxDataAttrs(ctx)}`;
        titleHtml = `<div class="tm-pod-name">${esc(r.displayName || `@${r.handle}`)}</div>
          <div class="tm-pod-meta">@${esc(r.handle)} · ${esc(r.owner)} · ${esc(r.accountType)}</div>`;
        subHtml = `<span>发帖 ${fmt(r.postsCount)}</span><span>涨粉 ${r.followerGrowth == null ? '未获取' : sgn(r.followerGrowth)}</span>`;
      } else if (tab === 'type') {
        titleHtml = `<div class="tm-pod-name">${esc(r.accountType)}</div>
          <div class="tm-pod-meta">赛道共 ${fmt(r.totalAccounts)} 个号 · 冻结率 ${r.frozenRate ?? 0}%</div>`;
        subHtml = `<span>发布 ${fmt(r.postsCount)}</span><span>均播 ${r.avgImpressions == null ? '–' : esc(compactNum(r.avgImpressions))}</span><span>涨粉 ${r.followerGrowth == null ? '未获取' : sgn(r.followerGrowth)}</span>`;
      } else {
        cardAction = ` data-tm-open-member="${esc(r.owner)}"${ctxDataAttrs(ctx)}`;
        titleHtml = `<div class="tm-pod-name">${esc(r.owner)}</div>
          <div class="tm-pod-meta">在管 ${fmt(r.totalAccounts)} 号（正常 ${fmt(r.activeCount)} / 冻 ${fmt(r.frozenCount)}）· 点看详情 ›</div>`;
        subHtml = `<span>发布 ${fmt(r.postsCount)}</span><span>均播 ${r.avgImpressions == null ? '–' : esc(compactNum(r.avgImpressions))}</span><span>涨粉 ${r.followerGrowth == null ? '未获取' : sgn(r.followerGrowth)}</span>`;
      }
      return `<div class="tm-pod-slot slot-${pos}">
        <div class="tm-pod-card pod-${pos}${cardAction ? ' clickable' : ''}"${cardAction}>
          <div class="tm-pod-top">
            <span class="tm-rank-badge">${isChamp ? crownSvg : ''}${medalLabel}</span>
            ${rankDeltaBadge(r.rankDelta, r.prevRank)}
          </div>
          ${titleHtml}
          <div class="tm-pod-val">${esc(formatMetricValue(activeMetric, r.metricValue))}</div>
          <div class="tm-pod-mom"><span class="tm-pod-mlab">${esc(metricLabel(activeMetric))}</span>${momChip(r.metricMom)}</div>
          <div class="tm-pod-sub">${subHtml}</div>
        </div>
        <div class="tm-pedestal ped-${pos}">
          <span class="tm-ped-num">${pos}</span>
          <span class="tm-ped-tag">${pedestalTag}</span>
        </div>
      </div>`;
    };

    // 桌面端经典游戏三角形排列：左 2 · 中 1（最高）· 右 3；不足 3 人自动居中平衡
    const arranged = top3.length >= 3
      ? [buildCard(top3[1], 2), buildCard(top3[0], 1), buildCard(top3[2], 3)]
      : (top3.length === 2 ? [buildCard(top3[1], 2), buildCard(top3[0], 1)] : [buildCard(top3[0], 1)]);

    return `<div class="tm-podium-stage count-${top3.length}">${arranged.join('')}</div>`;
  }

  // 右侧可滚动宽抽屉：成员详情（第一层）<-> 单账号公开帖子流水（第二层）
  function drawerRangeQuery(dr) {
    const qs = new URLSearchParams();
    if (dr.week) qs.set('week', dr.week);
    else if (dr.month) qs.set('month', dr.month);
    else qs.set('range', dr.range || 'this_week');
    return qs;
  }

  function renderDrawerRangeBar(dr, winLabel) {
    const activeRange = (!dr.week && !dr.month) ? (dr.range || 'this_week') : '';
    const tabs = [
      ['this_week', '本周'],
      ['last_week', '上周'],
      ['30d', '近30天'],
      ['this_month', '本月'],
    ].map(([k, lab]) => `<button type="button" class="ct ${activeRange === k ? 'on' : ''}" data-tm-dr-range="${k}">${lab}</button>`).join('');
    return `<div class="tm-drawer-subbar">
      <div class="ctabs" style="margin:0">${tabs}</div>
      ${winLabel ? `<span class="mpill">${esc(winLabel)}</span>` : ''}
    </div>`;
  }

  function renderMemberDrawerBody(d, dr) {
    const s = d.summary || {};
    const ctx = { range: dr.range, week: dr.week, month: dr.month };
    const kpiGrid = `<div class="tm-dr-kpis">
      <div class="panel tile accent-blue">
        <div class="lab">在管账号（正常 / 冻结）</div>
        <div class="val">${fmt(s.totalAccounts)}</div>
        <div class="dl">正常 ${fmt(s.activeCount)} · 养号 ${fmt(s.warmingCount)} · 冻结 ${fmt(s.frozenCount)}（${s.frozenRate ?? 0}%）${s.abnormalCount ? ` · 异常 ${fmt(s.abnormalCount)}` : ''}</div>
      </div>
      <div class="panel tile accent-amber">
        <div class="lab">窗口总曝光</div>
        <div class="val">${s.impressions == null ? '未获取' : fmt(s.impressions)}</div>
        <div class="dl">${momChip(s.mom?.impressions) || '上期无对照'} · 单号均播 ${s.avgImpressions == null ? '–' : fmt(s.avgImpressions)}</div>
      </div>
      <div class="panel tile accent-green">
        <div class="lab">窗口净涨粉</div>
        <div class="val">${s.followerGrowth == null ? '未获取' : sgn(s.followerGrowth)}</div>
        <div class="dl">${momChip(s.mom?.followerGrowth) || '上期无对照'} · 累计粉丝 ${s.totalFollowers == null ? '–' : fmt(s.totalFollowers)}</div>
      </div>
      <div class="panel tile accent-indigo">
        <div class="lab">窗口发布条数</div>
        <div class="val">${fmt(s.postsCount)}</div>
        <div class="dl">${momChip(s.mom?.postsCount) || '上期无对照'} · 单号均发 ${s.avgPosts ?? 0} 帖</div>
      </div>
    </div>`;

    // 健康分段条 + 冻结/异常原因清单
    const total = s.totalAccounts || 0;
    const active = s.activeCount || 0;
    const warming = s.warmingCount || 0;
    const frozen = s.frozenCount || 0;
    const abnormalOnly = Math.max(0, total - active - warming - frozen);
    const segs = [
      { label: '正常', count: active, color: 'var(--success)' },
      { label: '养号', count: warming, color: 'var(--accent)' },
      { label: '异常', count: abnormalOnly, color: 'var(--warning)' },
      { label: '冻结', count: frozen, color: 'var(--danger)' },
    ];
    const segPcts = allocateRoundedPcts(segs.map(x => x.count), total, 1);
    const segWidths = allocateRoundedPcts(segs.map(x => x.count), total, 2);
    const issueAccounts = (d.accounts || []).filter(a => a.isFrozen || a.isAbnormal);
    const issueList = total === 0
      ? '<div class="fine" style="margin:6px 0 0">当前统计周期暂无在管账号。</div>'
      : (issueAccounts.length
        ? `<div class="tm-dr-issues">${issueAccounts.map(a => `<div class="tm-dr-issue">
            <button type="button" class="tm-acct-btn" data-tm-open-account="${esc(a.handle)}" data-tm-acct-owner="${esc(d.owner)}"${ctxDataAttrs(ctx)}><b>${esc(a.displayName || `@${a.handle}`)}</b></button>
            ${healthChip(a)}
            <span class="fine" style="margin:0">${esc((a.healthReasons || []).join(' · ') || a.statusDetail || a.healthLabel)}</span>
          </div>`).join('')}</div>`
        : '<div class="fine" style="margin:6px 0 0;color:var(--good)">名下全部账号当前无冻结或异常预警。</div>');

    const healthCard = `<div class="panel">
      <div class="ph"><h3>账号健康状态</h3><span class="note">正常率 ${s.activeRate ?? 0}% · 冻结率 ${s.frozenRate ?? 0}%</span></div>
      ${total > 0 ? `<div class="tm-seg-bar">${segs.map((x, i) => (x.count > 0 ? `<i style="width:${segWidths[i].toFixed(2)}%;background:${x.color}" data-tip="${esc(`${x.label}：${x.count} 个（${segPcts[i].toFixed(1)}%）`)}"></i>` : '')).join('')}</div>` : ''}
      <div class="tm-health-leg" style="margin-bottom:8px;padding-bottom:8px">${segs.map((x, i) => `<div class="tm-hl-item"><i style="background:${x.color}"></i><span>${esc(x.label)}</span><b>${x.count}</b><small>${segPcts[i].toFixed(1)}%</small></div>`).join('')}</div>
      ${issueList}
    </div>`;

    const topPostsHtml = (d.topPosts || []).length
      ? `<div class="tm-post-list">${(d.topPosts || []).map((p, idx) => {
        const postHref = safeUrl(p.url);
        const bodyText = String(p.text || '').trim();
        return `<div class="tm-post-item">
          <div class="tm-post-hd">
            <span class="tm-rk-dot ${idx < 3 ? `top${idx + 1}` : ''}">${idx + 1}</span>
            <button type="button" class="tm-acct-btn" data-tm-open-account="${esc(p.handle)}" data-tm-acct-owner="${esc(d.owner)}"${ctxDataAttrs(ctx)}><b>${esc(p.displayName)}</b></button>
            ${Editorial.groupPill(p.accountType)}
            <span class="tm-post-time">${esc(formatPostTime(p.createdAt))}</span>
            ${postHref ? `<a class="tm-ext-a" href="${postHref}" target="_blank" rel="noopener noreferrer" title="打开 X 原帖">原帖 ↗</a>` : ''}
          </div>
          <div class="tm-post-txt">${esc(bodyText ? bodyText.slice(0, 140) : '（无正文）')}${bodyText.length > 140 ? '…' : ''}</div>
          <div class="tm-post-stats">
            <span class="imp">曝光 <b>${p.impressions == null ? '未获取' : Number(p.impressions).toLocaleString('zh-CN')}</b></span>
            <span>赞 <b>${p.likes == null ? '–' : Number(p.likes).toLocaleString('zh-CN')}</b></span>
            <span>转 <b>${p.reposts == null ? '–' : Number(p.reposts).toLocaleString('zh-CN')}</b></span>
            <span>评 <b>${p.replies == null ? '–' : Number(p.replies).toLocaleString('zh-CN')}</b></span>
            <span>藏 <b>${p.bookmarks == null ? '–' : Number(p.bookmarks).toLocaleString('zh-CN')}</b></span>
          </div>
        </div>`;
      }).join('')}</div>`
      : '<div class="empty" style="height:86px">当前周期暂无公开帖子记录</div>';

    const acctRows = (d.accounts || []).map(a => `<tr>
      <td>${accountLinkCell(a, '', ctx)}</td>
      <td>${Editorial.groupPill(a.accountType)}</td>
      <td>${healthChip(a)}</td>
      <td class="n">${numText(a.followers)}<div class="fine">${growthHtml(a.followerGrowth)}</div></td>
      <td class="n">${fmt(a.postsCount)}</td>
      <td class="n"><b>${numText(a.impressions, '未获取')}</b>${momChip(a.mom?.impressions)}</td>
    </tr>`).join('') || '<tr><td colspan="6"><div class="empty" style="height:90px">当前周期暂无在管账号</div></td></tr>';

    return `${d.windowNote ? `<div class="tm-dr-note">${esc(d.windowNote)}</div>` : ''}
      ${kpiGrid}
      <div class="tm-dr-stack">
        ${renderTrendChart(d.dailyTrend, `${d.owner} · 日曝光与发帖走势`)}
        ${renderTypeDonut(d.byAccountType, s.impressions)}
        ${healthCard}
        <div class="panel">
          <div class="ph"><h3>窗口最高曝光 Top 5 帖</h3><span class="note">点击账号可查看该号全部公开帖子流水</span></div>
          ${topPostsHtml}
        </div>
        <div class="panel">
          <div class="ph"><h3>名下账号明细（${(d.accounts || []).length}）</h3><span class="note">点击账号名查看每日发帖时间与公开指标</span></div>
          <div class="tw"><table><thead><tr><th>账号</th><th>赛道</th><th>状态</th><th class="n">粉丝 / 涨粉</th><th class="n">发帖</th><th class="n">曝光 (环比)</th></tr></thead><tbody>${acctRows}</tbody></table></div>
        </div>
      </div>`;
  }

  function renderAccountDrawerBody(d, dr) {
    const a = d.account || {};
    const avgPerPost = a.postsCount > 0 && a.impressions != null ? Math.round(a.impressions / a.postsCount) : null;
    const kpiGrid = `<div class="tm-dr-kpis">
      <div class="panel tile accent-blue">
        <div class="lab">当前粉丝 / 周期涨粉</div>
        <div class="val">${a.followers == null ? '未获取' : fmt(a.followers)}</div>
        <div class="dl">涨粉 ${a.followerGrowth == null ? '未获取' : sgn(a.followerGrowth)} · 归属 ${esc(a.owner || '–')}</div>
      </div>
      <div class="panel tile accent-amber">
        <div class="lab">窗口总曝光</div>
        <div class="val">${a.impressions == null ? '未获取' : fmt(a.impressions)}</div>
        <div class="dl">单帖均播 ${avgPerPost == null ? '–' : fmt(avgPerPost)}</div>
      </div>
      <div class="panel tile accent-indigo">
        <div class="lab">窗口发布条数</div>
        <div class="val">${fmt(a.postsCount)}</div>
        <div class="dl">状态：${esc(a.healthLabel || '–')}${a.addedAt ? ` · 入组 ${esc(a.addedAt)}` : ''}</div>
      </div>
      <div class="panel tile accent-green">
        <div class="lab">公开互动汇总</div>
        <div class="tm-mini-stats">
          <span>赞 <b>${a.likes == null ? '–' : fmt(a.likes)}</b></span>
          <span>转 <b>${a.reposts == null ? '–' : fmt(a.reposts)}</b></span>
          <span>评 <b>${a.replies == null ? '–' : fmt(a.replies)}</b></span>
          <span>藏 <b>${a.bookmarks == null ? '–' : fmt(a.bookmarks)}</b></span>
        </div>
      </div>
    </div>`;

    const issueNote = (a.isFrozen || a.isAbnormal)
      ? `<div class="tm-dr-note ${a.isFrozen ? 'crit' : 'warn'}">账号状态提示：${esc((a.healthReasons || []).join(' · ') || a.statusDetail || a.healthLabel)}</div>`
      : '';

    const rawPosts = Array.isArray(d.posts) ? d.posts : [];
    const sortBtns = `<div class="seg-mini">
      <button type="button" class="${dr.postSort !== 'impressions' ? 'on' : ''}" data-tm-dr-psort="time">按发布时间</button>
      <button type="button" class="${dr.postSort === 'impressions' ? 'on' : ''}" data-tm-dr-psort="impressions">按曝光最高</button>
    </div>`;

    const feedHtml = rawPosts.length
      ? `<div class="tm-post-list">${rawPosts.map(p => {
        const postHref = safeUrl(p.url);
        const bodyText = String(p.text || '').trim();
        return `<div class="tm-post-item">
          <div class="tm-post-hd">
            <span class="tm-post-time strong">${esc(formatPostTime(p.createdAt))}</span>
            <span class="b-tag">${esc(postKindLabel(p.kind))}</span>
            <span style="margin-left:auto;display:inline-flex;align-items:center;gap:10px">
              ${a.isPersonal ? `<a class="tm-ext-a" href="#/post/${encodeURIComponent(p.postId)}" data-tm-dr-close="1" title="查看个人版单帖采样曲线">采样曲线</a>` : ''}
              ${postHref ? `<a class="tm-ext-a" href="${postHref}" target="_blank" rel="noopener noreferrer">去 X 看原帖 ↗</a>` : ''}
            </span>
          </div>
          <div class="tm-post-txt full">${esc(bodyText || '（无正文）')}</div>
          <div class="tm-post-stats">
            <span class="imp">曝光 <b>${p.impressions == null ? '未获取' : Number(p.impressions).toLocaleString('zh-CN')}</b></span>
            <span>赞 <b>${p.likes == null ? '–' : Number(p.likes).toLocaleString('zh-CN')}</b></span>
            <span>转 <b>${p.reposts == null ? '–' : Number(p.reposts).toLocaleString('zh-CN')}</b></span>
            <span>评 <b>${p.replies == null ? '–' : Number(p.replies).toLocaleString('zh-CN')}</b></span>
            <span>藏 <b>${p.bookmarks == null ? '–' : Number(p.bookmarks).toLocaleString('zh-CN')}</b></span>
          </div>
        </div>`;
      }).join('')}</div>`
      : '<div class="empty" style="height:140px">该账号在此时间窗口内暂无公开发帖记录</div>';

    const countNote = d.truncated
      ? `${rawPosts.length} / 共 ${d.totalPosts} 帖 · 已按${dr.postSort === 'impressions' ? '曝光最高' : '最新发布'}截取前 ${rawPosts.length} 条`
      : `${rawPosts.length} 帖`;

    return `${d.windowNote ? `<div class="tm-dr-note">${esc(d.windowNote)}</div>` : ''}
      ${issueNote}
      ${kpiGrid}
      <div class="panel" style="margin-top:14px">
        <div class="ph">
          <h3>公开帖子流水（${esc(countNote)}）</h3>
          <div class="note">${sortBtns}</div>
        </div>
        ${feedHtml}
      </div>`;
  }

  function renderDrawerParts() {
    const dr = state.drawer;
    if (!dr.open) return { head: '', body: '', ariaLabel: '详情抽屉' };

    if (dr.view === 'account') {
      const qs = drawerRangeQuery(dr);
      qs.set('handle', dr.handle);
      qs.set('sort', dr.postSort === 'impressions' ? 'impressions' : 'time');
      const k = `acct|${dr.handle}|${qs.toString()}`;
      const slot = loadSlot('accountPosts', k, `/api/team/account-posts?${qs.toString()}`, () => syncDrawer());
      const d = slot.loadedKey === k ? slot.data : null;
      const acct = d?.account || {};
      const backOwner = acct.owner || dr.owner || '';
      const xUrl = `https://x.com/${encodeURIComponent(dr.handle)}`;
      const titleText = acct.displayName || `@${dr.handle}`;

      const head = `<div class="tm-drawer-hd-top">
          <div class="tm-drawer-title-wrap">
            ${backOwner ? `<button type="button" class="btn tm-back-btn" data-tm-dr-back="${esc(backOwner)}">← 返回 ${esc(backOwner)}</button>` : ''}
            <div class="tm-drawer-title-row">
              <h3>${esc(titleText)}</h3>
              <span class="fine" style="margin:0">@${esc(dr.handle)}</span>
              ${acct.accountType ? Editorial.groupPill(acct.accountType) : ''}
              ${d ? healthChip(acct) : ''}
            </div>
          </div>
          <div class="tm-drawer-hd-actions">
            <a class="btn" href="${xUrl}" target="_blank" rel="noopener noreferrer" style="padding:5px 10px;font-size:12px">X 主页 ↗</a>
            <button type="button" class="tm-drawer-close" data-tm-dr-close="1" aria-label="关闭抽屉">${ico('x', { size: 15 }) || '关闭'}</button>
          </div>
        </div>
        ${renderDrawerRangeBar(dr, d?.window?.fullLabel || '')}`;

      const body = d
        ? renderAccountDrawerBody(d, dr)
        : renderSlotFallback(slot, 'accountPosts', `正在加载 @${dr.handle} 的公开帖子…`);

      return { head, body, ariaLabel: '账号公开数据与帖子详情' };
    }

    const qs = drawerRangeQuery(dr);
    qs.set('owner', dr.owner);
    const k = `member|${dr.owner}|${qs.toString()}`;
    const slot = loadSlot('member', k, `/api/team/member?${qs.toString()}`, () => syncDrawer());
    const d = slot.loadedKey === k ? slot.data : null;

    if (d?.availableOwners?.length) dr.ownersCache = d.availableOwners;
    const owners = d?.availableOwners?.length
      ? d.availableOwners
      : (dr.ownersCache?.length ? dr.ownersCache : [dr.owner].filter(Boolean));
    const ownerSelect = owners.length > 1
      ? `<select class="tm-sel tm-dr-owner-sel" id="tm-md-owner" aria-label="切换成员">${owners.map(o => `<option value="${esc(o)}" ${o === dr.owner ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
      : '';
    const badges = [
      d?.rank != null ? `<span class="mpill ok">全组 #${d.rank} / ${d.totalOwners}</span>` : '',
      d?.impressionsSharePct != null ? `<span class="mpill">曝光占全组 ${d.impressionsSharePct}%</span>` : '',
    ].filter(Boolean).join('');

    const head = `<div class="tm-drawer-hd-top">
        <div class="tm-drawer-title-wrap">
          <div class="tm-drawer-title-row">
            <h3>${esc(dr.owner)}</h3>
            ${badges}
          </div>
        </div>
        <div class="tm-drawer-hd-actions">
          ${ownerSelect}
          <button type="button" class="tm-drawer-close" data-tm-dr-close="1" aria-label="关闭抽屉">${ico('x', { size: 15 }) || '关闭'}</button>
        </div>
      </div>
      ${renderDrawerRangeBar(dr, d?.window?.fullLabel || '')}`;

    const body = d
      ? renderMemberDrawerBody(d, dr)
      : renderSlotFallback(slot, 'member', `正在加载 ${dr.owner} 的详细数据…`);

    return { head, body, ariaLabel: '成员详情' };
  }

  function ensureDrawerRoot() {
    let root = document.getElementById?.('tm-drawer-root');
    if (!root && document.createElement && document.body?.append) {
      root = document.createElement('div');
      root.id = 'tm-drawer-root';
      root.className = 'tm-drawer-root';
      // 持久外壳只创建一次，保留真实 CSS 右滑入场/滑出过渡动画
      root.innerHTML = `<div class="tm-drawer-mask" data-tm-dr-close="1"></div>
        <aside class="tm-drawer" role="dialog" aria-modal="true" aria-label="成员详情">
          <div class="tm-drawer-hd"></div>
          <div class="tm-drawer-body"></div>
        </aside>`;
      document.body.append(root);
    }
    return root;
  }

  function hideGlobalTip() {
    const tipEl = document.getElementById?.('tip');
    if (tipEl?.style) tipEl.style.display = 'none';
  }

  function syncDrawer({ resetScroll = false, opening = false } = {}) {
    const root = ensureDrawerRoot();
    if (!root) return '';
    const hdEl = root.querySelector?.('.tm-drawer-hd');
    const bodyEl = root.querySelector?.('.tm-drawer-body');
    const asideEl = root.querySelector?.('.tm-drawer');
    const prevScroll = (!resetScroll && bodyEl) ? bodyEl.scrollTop : 0;

    if (state.drawer.open) {
      const { head, body, ariaLabel } = renderDrawerParts();
      if (asideEl?.setAttribute) asideEl.setAttribute('aria-label', ariaLabel);
      if (hdEl && bodyEl) {
        hdEl.innerHTML = head;
        bodyEl.innerHTML = body;
      } else {
        // 兼容轻量测试沙盒未实现子元素 querySelector 的场景
        root.innerHTML = `<div class="tm-drawer-mask" data-tm-dr-close="1"></div><aside class="tm-drawer"><div class="tm-drawer-hd">${head}</div><div class="tm-drawer-body">${body}</div></aside>`;
      }
      if (bodyEl) bodyEl.scrollTop = resetScroll ? 0 : prevScroll;
      if (document.body?.style) document.body.style.overflow = 'hidden';
      if (root.classList) {
        if (opening && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (state.drawer.open) root.classList.toggle('open', true);
          });
        } else {
          root.classList.toggle('open', true);
        }
      }
      return `${head}${body}`;
    }

    if (root.classList) root.classList.toggle('open', false);
    if (document.body?.style) document.body.style.overflow = '';
    hideGlobalTip();
    return '';
  }

  function applyDrawerWindow(opts = {}) {
    if (opts.week) {
      state.drawer.week = opts.week;
      state.drawer.month = '';
    } else if (opts.month) {
      state.drawer.month = opts.month;
      state.drawer.week = '';
    } else {
      state.drawer.range = opts.range || state.drawer.range || 'this_week';
      state.drawer.week = '';
      state.drawer.month = '';
    }
  }

  function openMemberDrawer(owner, opts = {}) {
    const name = String(owner || '').trim();
    if (!name) return;
    const wasClosed = !state.drawer.open;
    state.drawer.open = true;
    state.drawer.view = 'member';
    state.drawer.owner = name;
    state.drawer.handle = '';
    applyDrawerWindow(opts);
    syncDrawer({ resetScroll: true, opening: wasClosed });
  }

  function openAccountDrawer(handle, opts = {}) {
    const clean = String(handle || '').trim().replace(/^@+/, '');
    if (!clean) return;
    const wasClosed = !state.drawer.open;
    state.drawer.open = true;
    state.drawer.view = 'account';
    state.drawer.handle = clean;
    state.drawer.owner = opts.owner ? String(opts.owner).trim() : '';
    applyDrawerWindow(opts);
    syncDrawer({ resetScroll: true, opening: wasClosed });
  }

  function closeDrawer() {
    if (!state.drawer.open) return;
    state.drawer.open = false;
    state.drawer.owner = '';
    state.drawer.handle = '';
    // 作废在途抽屉请求，避免关闭后慢请求失败仍弹 toast
    for (const key of ['member', 'accountPosts']) {
      state.slots[key].reqSeq += 1;
      state.slots[key].pendingKey = '';
    }
    syncDrawer();
  }

  function isDrawerOpen() {
    return Boolean(state.drawer.open);
  }

  function renderOverview(S, rerender) {
    const slot = loadSlot(
      'overview',
      state.overviewRange,
      `/api/team/overview?range=${encodeURIComponent(state.overviewRange)}`,
      rerender,
    );
    const d = slot.loadedKey === state.overviewRange ? slot.data : null;
    const rangeTabs = [
      ['this_week', '本周(进行中)'],
      ['last_week', '上周(完整周)'],
      ['30d', '近 30 天'],
      ['this_month', '本月'],
    ].map(([k, lab]) => `<button type="button" class="ct ${state.overviewRange === k ? 'on' : ''}" data-tm-ov-range="${k}">${lab}</button>`).join('');

    const syncRunning = Boolean(S?.ops?.running);
    const syncBtn = `<button type="button" class="btn pri" data-ops-sync="team" ${syncRunning ? 'disabled' : ''}>${syncRunning ? '采集中…' : '立即采集团队账号'}</button>`;

    if (!d) {
      return `<div class="tm-bar"><div class="tm-bar-l"><div class="ctabs" style="margin:0">${rangeTabs}</div></div><div class="tm-bar-r">${syncBtn}</div></div>
        ${renderSlotFallback(slot, 'overview', '正在加载团队总览…')}`;
    }

    const s = d.summary || {};
    const cards = `<div class="grid g4">${kpiCard({
      icon: 'users',
      label: '组内账号总数',
      right: s.abnormalCount ? `<span class="st-l1 warn">${stDot('warn')}<span>异常 ${fmt(s.abnormalCount)}</span></span>` : `<span class="st-l1 ok">${stDot('ok')}<span>正常</span></span>`,
      value: fmt(s.totalAccounts),
      footer: `<div class="stat-pairs cols-3"><div class="sp-item"><span class="sp-k">正常</span><b class="sp-v num">${fmt(s.activeCount)}</b></div><div class="sp-item"><span class="sp-k">养号</span><b class="sp-v num">${fmt(s.warmingCount)}</b></div><div class="sp-item"><span class="sp-k">冻结</span><b class="sp-v num">${fmt(s.frozenCount)}</b></div></div>`,
    })}${kpiCard({
      icon: 'eye',
      iconTone: 'accent',
      label: '组内总曝光',
      value: s.impressions == null ? '未获取' : fmt(s.impressions),
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">单号均曝光</span><b class="sp-v num">${s.avgImpressions == null ? '—' : fmt(s.avgImpressions)}</b></div><div class="sp-item"><span class="sp-k">成员</span><b class="sp-v num">${fmt(s.ownerCount)} 人</b></div></div>`,
    })}${kpiCard({
      icon: 'trending-up',
      iconTone: 'success',
      label: '组内净涨粉',
      value: s.followerGrowth == null ? '未获取' : sgn(s.followerGrowth),
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">单号均涨粉</span><b class="sp-v num">${s.avgFollowerGrowth == null ? '—' : sgn(s.avgFollowerGrowth)}</b></div><div class="sp-item"><span class="sp-k">累计粉丝</span><b class="sp-v num">${s.totalFollowers == null ? '—' : fmt(s.totalFollowers)}</b></div></div>`,
    })}${kpiCard({
      icon: 'file-text',
      label: '组内发布条数',
      value: fmt(s.postsCount),
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">单号均发布</span><b class="sp-v num">${s.avgPosts ?? 0} 帖</b></div><div class="sp-item"><span class="sp-k">账号类型</span><b class="sp-v num">${fmt(s.accountTypeCount)} 类</b></div></div>`,
    })}</div>`;

    const viewTabs = [
      ['owner', `按成员汇总（${(d.byOwner || []).length}）`],
      ['type', `按账号类型（${(d.byAccountType || []).length}）`],
      ['account', `单账号明细（${(d.accounts || []).length}）`],
    ].map(([k, lab]) => `<button type="button" class="ct ${state.overviewTab === k ? 'on' : ''}" data-tm-ov-tab="${k}">${lab}</button>`).join('');

    const ovCtx = { range: state.overviewRange };
    let tableHtml = '';
    if (state.overviewTab === 'owner') {
      const rows = (d.byOwner || []).map(r => `<tr>
        <td>${ownerLink(r.owner, ovCtx)}</td>
        <td class="n">${fmt(r.totalAccounts)}</td>
        <td class="n">${fmt(r.activeCount)}</td>
        <td class="n">${fmt(r.warmingCount)}</td>
        <td class="n">${r.frozenCount ? `<b style="color:var(--crit)">${fmt(r.frozenCount)}</b> <span class="fine">(${r.frozenRate}%)</span>` : '0'}</td>
        <td class="n">${fmt(r.postsCount)}</td>
        <td class="n"><b>${numText(r.impressions, '未获取')}</b></td>
        <td class="n">${numText(r.avgImpressions)}</td>
        <td class="n">${growthHtml(r.followerGrowth)}</td>
        <td class="n">${growthHtml(r.avgFollowerGrowth)}</td>
      </tr>`).join('') || '<tr><td colspan="10"><div class="empty" style="height:14vh">暂无团队账号，请先到「团队名单」下载模板批量导入。</div></td></tr>';
      tableHtml = `<div class="tw"><table><thead><tr><th>成员</th><th class="n">总账号</th><th class="n">正常</th><th class="n">养号</th><th class="n">冻结(占比)</th><th class="n">发布条数</th><th class="n">总曝光</th><th class="n">单号均曝光</th><th class="n">总涨粉</th><th class="n">单号均涨粉</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (state.overviewTab === 'type') {
      const rows = (d.byAccountType || []).map(r => `<tr>
        <td>${Editorial.groupPill(r.accountType)}</td>
        <td class="n">${fmt(r.totalAccounts)}</td>
        <td class="n">${fmt(r.activeCount)}</td>
        <td class="n">${r.frozenCount ? `<b style="color:var(--crit)">${fmt(r.frozenCount)}</b> <span class="fine">(${r.frozenRate}%)</span>` : '0'}</td>
        <td class="n">${fmt(r.postsCount)}</td>
        <td class="n"><b>${numText(r.impressions, '未获取')}</b></td>
        <td class="n">${numText(r.avgImpressions)}</td>
        <td class="n">${growthHtml(r.followerGrowth)}</td>
        <td class="n">${growthHtml(r.avgFollowerGrowth)}</td>
      </tr>`).join('') || '<tr><td colspan="9"><div class="empty" style="height:14vh">暂无账号类型数据</div></td></tr>';
      tableHtml = `<div class="tw"><table><thead><tr><th>账号类型</th><th class="n">总账号</th><th class="n">正常</th><th class="n">冻结(占比)</th><th class="n">发布条数</th><th class="n">总曝光</th><th class="n">单号均曝光</th><th class="n">总涨粉</th><th class="n">单号均涨粉</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else {
      const owners = [...new Set((d.accounts || []).map(a => a.owner))];
      const types = [...new Set((d.accounts || []).map(a => a.accountType))];
      const filtered = (d.accounts || []).filter(a => {
        if (state.overviewFilterOwner !== 'all' && a.owner !== state.overviewFilterOwner) return false;
        if (state.overviewFilterType !== 'all' && a.accountType !== state.overviewFilterType) return false;
        if (state.overviewFilterHealth !== 'all') {
          if (state.overviewFilterHealth === 'abnormal') { if (!a.isAbnormal) return false; }
          else if (a.health !== state.overviewFilterHealth) return false;
        }
        return true;
      }).sort((a, b) => {
        const key = state.overviewSort;
        const av = a[key] ?? -1e15;
        const bv = b[key] ?? -1e15;
        return bv - av;
      });
      const filterBar = `<div class="tm-bar" style="margin:0 0 12px"><div class="tm-bar-l">
        <select class="tm-sel" id="tm-ov-f-owner"><option value="all">全部成员</option>${owners.map(o => `<option value="${esc(o)}" ${state.overviewFilterOwner === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>
        <select class="tm-sel" id="tm-ov-f-type"><option value="all">全部类型</option>${types.map(t => `<option value="${esc(t)}" ${state.overviewFilterType === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <select class="tm-sel" id="tm-ov-f-health">
          <option value="all" ${state.overviewFilterHealth === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="active" ${state.overviewFilterHealth === 'active' ? 'selected' : ''}>正常运营</option>
          <option value="warming" ${state.overviewFilterHealth === 'warming' ? 'selected' : ''}>养号中</option>
          <option value="frozen" ${state.overviewFilterHealth === 'frozen' ? 'selected' : ''}>冻结</option>
          <option value="abnormal" ${state.overviewFilterHealth === 'abnormal' ? 'selected' : ''}>异常预警</option>
        </select>
        <select class="tm-sel" id="tm-ov-sort">
          <option value="impressions" ${state.overviewSort === 'impressions' ? 'selected' : ''}>按曝光降序</option>
          <option value="followerGrowth" ${state.overviewSort === 'followerGrowth' ? 'selected' : ''}>按涨粉降序</option>
          <option value="postsCount" ${state.overviewSort === 'postsCount' ? 'selected' : ''}>按发布降序</option>
          <option value="followers" ${state.overviewSort === 'followers' ? 'selected' : ''}>按粉丝降序</option>
        </select>
        <span class="fine" style="margin:0">匹配 ${filtered.length} 个号</span>
      </div></div>`;
      const rows = filtered.slice(0, 200).map(a => `<tr>
        <td>${accountLinkCell(a, '', ovCtx)}</td>
        <td>${ownerLink(a.owner, ovCtx)}</td>
        <td>${Editorial.groupPill(a.accountType)}</td>
        <td>${healthChip(a)}</td>
        <td class="n">${numText(a.followers)}</td>
        <td class="n">${growthHtml(a.followerGrowth)}</td>
        <td class="n">${fmt(a.postsCount)}</td>
        <td class="n"><b>${numText(a.impressions, '未获取')}</b></td>
        <td class="n">${a.engagementRate == null ? '<span style="color:var(--t3)">–</span>' : `${a.engagementRate}%`}</td>
      </tr>`).join('') || '<tr><td colspan="9"><div class="empty" style="height:14vh">没有匹配的账号</div></td></tr>';
      tableHtml = `${filterBar}<div class="tw"><table><thead><tr><th>账号</th><th>成员</th><th>类型</th><th>状态</th><th class="n">当前粉丝</th><th class="n">涨粉</th><th class="n">发布</th><th class="n">曝光</th><th class="n">互动率</th></tr></thead><tbody>${rows}</tbody></table></div>${filtered.length > 200 ? `<p class="fine">当前展示前 200 个号，可使用上方筛选精确定位。</p>` : ''}`;
    }

    const chartsGrid = `<div class="tm-charts-grid">
      ${renderTrendChart(d.dailyTrend)}
      ${renderTypeDonut(d.byAccountType, s.impressions)}
      ${renderOwnerBarChart(d.byOwner, state.overviewChartMetric, ovCtx)}
      ${renderHealthChart(s, d.byOwner, ovCtx)}
    </div>`;

    return `<div class="tm-bar">
        <div class="tm-bar-l"><div class="ctabs" style="margin:0">${rangeTabs}</div><span class="mpill">${esc(d.window?.fullLabel || '')}</span></div>
        <div class="tm-bar-r"><a class="btn" href="#/team/accounts">管理团队名单</a>${syncBtn}</div>
      </div>
      ${cards}
      <div class="sec"><div class="sec-l"><h2>组内多维可视化</h2><span class="sec-sub">悬停图表查看精准明细 · 实时联动当前时间窗口</span></div></div>
      ${chartsGrid}
      <div class="sec"><div class="sec-l"><h2>组内多维拆解</h2></div></div>
      <div class="panel">
        <div class="ctabs" style="margin:0 0 14px">${viewTabs}</div>
        ${tableHtml}
      </div>`;
  }

  function buildTeamWeeklyMarkdown(d) {
    const inv = d.inventory || {};
    const tot = d.totals || {};
    const lines = [
      `## 团队周报（${d.window?.fullLabel || ''}）`,
      '',
      `- **账号盘点**：总计 ${inv.total ?? 0} 个 · 正常运营 ${inv.active ?? 0}（${inv.activeRate ?? 0}%）· 冻结 ${inv.frozen ?? 0}（${inv.frozenRate ?? 0}%）· 养号 ${inv.warming ?? 0} · 本周新增 ${inv.newAccounts ?? 0}`,
      `- **周曝光**：${tot.impressions == null ? '未获取' : Number(tot.impressions).toLocaleString('zh-CN')}${tot.mom?.impressions?.pct != null ? `（较上周 ${tot.mom.impressions.pct > 0 ? '+' : ''}${tot.mom.impressions.pct}%）` : ''}`,
      `- **周发布**：${tot.postsCount ?? 0} 帖${tot.mom?.postsCount?.pct != null ? `（较上周 ${tot.mom.postsCount.pct > 0 ? '+' : ''}${tot.mom.postsCount.pct}%）` : ''}`,
      `- **周涨粉**：${tot.followerGrowth == null ? '未获取' : (tot.followerGrowth > 0 ? '+' : '') + Number(tot.followerGrowth).toLocaleString('zh-CN')}`,
      '',
      '### 按成员周表现',
      '| 成员 | 总号/正常/冻结/新增 | 周发布 | 周曝光 | 上周环比 | 周涨粉 |',
      '| --- | --- | ---: | ---: | ---: | ---: |',
    ];
    for (const r of (d.byOwner || [])) {
      const pctStr = r.mom?.impressions?.pct != null ? `${r.mom.impressions.pct > 0 ? '+' : ''}${r.mom.impressions.pct}%` : '–';
      const safeOwner = String(r.owner || '').replace(/\|/g, '｜');
      lines.push(`| ${safeOwner} | ${r.totalAccounts}/${r.activeCount}/${r.frozenCount}/${r.newAccounts} | ${r.postsCount} | ${r.impressions == null ? '未获取' : Number(r.impressions).toLocaleString('zh-CN')} | ${pctStr} | ${r.followerGrowth == null ? '未获取' : (r.followerGrowth > 0 ? '+' : '') + Number(r.followerGrowth).toLocaleString('zh-CN')} |`);
    }
    return lines.join('\n');
  }

  function renderWeekly(S, rerender) {
    const k = `${state.weeklyMode}|${state.weeklyStart}`;
    const qs = new URLSearchParams({ mode: state.weeklyMode });
    if (state.weeklyStart) qs.set('week', state.weeklyStart);
    const slot = loadSlot('weekly', k, `/api/team/weekly?${qs.toString()}`, rerender);
    const d = slot.loadedKey === k ? slot.data : null;

    const modeTabs = `<div class="ctabs" style="margin:0">
      <button type="button" class="ct ${!state.weeklyStart && state.weeklyMode === 'last_full' ? 'on' : ''}" data-tm-wk-mode="last_full">上周(完整周)</button>
      <button type="button" class="ct ${!state.weeklyStart && state.weeklyMode === 'current' ? 'on' : ''}" data-tm-wk-mode="current">本周(进行中)</button>
    </div>`;

    if (!d) {
      return `<div class="tm-bar"><div class="tm-bar-l">${modeTabs}</div></div>${renderSlotFallback(slot, 'weekly', '正在加载团队周报…')}`;
    }

    const weekOpts = (d.weekOptions || []).map(w => `<option value="${esc(w.key)}" ${w.key === d.window?.key ? 'selected' : ''}>${esc(w.label)}${w.tag ? ` · ${esc(w.tag)}` : ''}</option>`).join('');
    const inv = d.inventory || {};
    const tot = d.totals || {};

    const breakdownTags = [
      ...(inv.frozenBreakdown || []).map(b => `<button type="button" class="tm-tag" data-tm-jump-health="frozen" style="cursor:pointer;border:1px solid rgba(220,38,38,.22);color:var(--crit);background:rgba(220,38,38,.06)" title="点击前往团队名单查看冻结账号">${esc(b.reason)} ${fmt(b.count)}</button>`),
      ...(inv.abnormalBreakdown || []).map(b => `<button type="button" class="tm-tag" data-tm-jump-health="abnormal" style="cursor:pointer;border:1px solid rgba(217,119,6,.24);color:var(--warn);background:rgba(245,158,11,.08)" title="点击前往团队名单查看异常预警账号">${esc(b.reason)} ${fmt(b.count)}</button>`),
    ].join('');

    const invCards = `<div class="grid g4">${kpiCard({
      icon: 'users',
      label: '账号盘点',
      right: inv.newAccounts ? `<span class="b-tag accent num">新增 +${fmt(inv.newAccounts)}</span>` : '',
      value: fmt(inv.total),
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">正常运营</span><b class="sp-v num">${fmt(inv.active)} (${inv.activeRate ?? 0}%)</b></div><div class="sp-item"><span class="sp-k">养号</span><b class="sp-v num">${fmt(inv.warming)}</b></div></div>`,
    })}${kpiCard({
      icon: 'ban',
      iconTone: inv.frozen ? 'danger' : '',
      label: '冻结账号 / 占比',
      value: fmt(inv.frozen),
      unit: `${inv.frozenRate ?? 0}%`,
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">异常预警</span><b class="sp-v num">${fmt(inv.abnormal)} 个</b></div><div class="sp-item"><span class="sp-k">上周新增</span><b class="sp-v num">${fmt(inv.prevNewAccounts)}</b></div></div>${breakdownTags ? `<div class="tm-tags" style="margin-top:8px">${breakdownTags}</div>` : ''}`,
    })}${kpiCard({
      icon: 'eye',
      iconTone: 'accent',
      label: '周曝光 / 环比',
      right: momChip(tot.mom?.impressions, { showDelta: true }),
      value: tot.impressions == null ? '未获取' : fmt(tot.impressions),
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">周发布</span><b class="sp-v num">${fmt(tot.postsCount)} 帖</b></div></div>`,
    })}${kpiCard({
      icon: 'trending-up',
      iconTone: 'success',
      label: '周涨粉 / 环比',
      right: momChip(tot.mom?.followerGrowth, { showDelta: true }),
      value: tot.followerGrowth == null ? '未获取' : sgn(tot.followerGrowth),
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">单号均曝光</span><b class="sp-v num">${tot.avgImpressions == null ? '—' : fmt(tot.avgImpressions)}</b></div></div>`,
    })}</div>`;

    const viewTabs = [
      ['owner', `按成员周报（${(d.byOwner || []).length}）`],
      ['type', `按账号类型周报（${(d.byAccountType || []).length}）`],
      ['account', `单账号周明细（${(d.accounts || []).length}）`],
    ].map(([k2, lab]) => `<button type="button" class="ct ${state.weeklyTab === k2 ? 'on' : ''}" data-tm-wk-tab="${k2}">${lab}</button>`).join('');

    const wkCtx = d.window?.from ? { week: d.window.from } : { range: 'last_week' };
    let tbl = '';
    if (state.weeklyTab === 'owner') {
      const rows = (d.byOwner || []).map(r => `<tr>
        <td>${ownerLink(r.owner, wkCtx)}</td>
        <td class="n">${fmt(r.totalAccounts)} / <span style="color:var(--good)">${fmt(r.activeCount)}</span> / <span style="color:${r.frozenCount ? 'var(--crit)' : 'var(--t3)'}">${fmt(r.frozenCount)}</span></td>
        <td class="n">${r.newAccounts ? `<b style="color:var(--info)">+${fmt(r.newAccounts)}</b>` : '0'}</td>
        <td class="n">${fmt(r.postsCount)}${momChip(r.mom?.postsCount)}</td>
        <td class="n"><b>${numText(r.impressions, '未获取')}</b>${momChip(r.mom?.impressions)}</td>
        <td class="n">${numText(r.avgImpressions)}</td>
        <td class="n">${growthHtml(r.followerGrowth)}${momChip(r.mom?.followerGrowth)}</td>
      </tr>`).join('') || '<tr><td colspan="7"><div class="empty" style="height:14vh">该周无团队数据</div></td></tr>';
      tbl = `<div class="tw"><table><thead><tr><th>成员</th><th class="n">总 / 正常 / 冻结</th><th class="n">本周新增</th><th class="n">周发布条数 (环比)</th><th class="n">周曝光 (环比)</th><th class="n">单号均曝光</th><th class="n">周涨粉 (环比)</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (state.weeklyTab === 'type') {
      const rows = (d.byAccountType || []).map(r => `<tr>
        <td>${Editorial.groupPill(r.accountType)}</td>
        <td class="n">${fmt(r.totalAccounts)} / ${fmt(r.activeCount)} / ${r.frozenCount ? `<b style="color:var(--crit)">${fmt(r.frozenCount)}</b> (${r.frozenRate}%)` : '0'}</td>
        <td class="n">${r.newAccounts ? `+${fmt(r.newAccounts)}` : '0'}</td>
        <td class="n">${fmt(r.postsCount)}${momChip(r.mom?.postsCount)}</td>
        <td class="n"><b>${numText(r.impressions, '未获取')}</b>${momChip(r.mom?.impressions)}</td>
        <td class="n">${numText(r.avgImpressions)}</td>
        <td class="n">${growthHtml(r.followerGrowth)}${momChip(r.mom?.followerGrowth)}</td>
      </tr>`).join('') || '<tr><td colspan="7"><div class="empty" style="height:14vh">该周无类型数据</div></td></tr>';
      tbl = `<div class="tw"><table><thead><tr><th>账号类型</th><th class="n">总 / 正常 / 冻结</th><th class="n">本周新增</th><th class="n">周发布条数 (环比)</th><th class="n">周曝光 (环比)</th><th class="n">单号均曝光</th><th class="n">周涨粉 (环比)</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else {
      const owners = [...new Set((d.accounts || []).map(a => a.owner))];
      const types = [...new Set((d.accounts || []).map(a => a.accountType))];
      const filtered = (d.accounts || []).filter(a => {
        if (state.weeklyFilterOwner !== 'all' && a.owner !== state.weeklyFilterOwner) return false;
        if (state.weeklyFilterType !== 'all' && a.accountType !== state.weeklyFilterType) return false;
        return true;
      });
      const filterBar = `<div class="tm-bar" style="margin:0 0 10px"><div class="tm-bar-l">
        <select class="tm-sel" id="tm-wk-f-owner"><option value="all">全部成员</option>${owners.map(o => `<option value="${esc(o)}" ${state.weeklyFilterOwner === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>
        <select class="tm-sel" id="tm-wk-f-type"><option value="all">全部类型</option>${types.map(t => `<option value="${esc(t)}" ${state.weeklyFilterType === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <span class="fine" style="margin:0">匹配 ${filtered.length} 个号</span>
      </div></div>`;
      const rows = filtered.slice(0, 200).map(a => `<tr>
        <td>${accountLinkCell(a, a.isNewInWindow ? ' · <span class="tm-tag self">本周新增</span>' : '', wkCtx)}</td>
        <td>${ownerLink(a.owner, wkCtx)}</td>
        <td>${Editorial.groupPill(a.accountType)}</td>
        <td>${healthChip(a)}</td>
        <td class="n">${fmt(a.postsCount)}${momChip(a.mom?.postsCount)}</td>
        <td class="n"><b>${numText(a.impressions, '未获取')}</b>${momChip(a.mom?.impressions)}</td>
        <td class="n">${growthHtml(a.followerGrowth)}</td>
      </tr>`).join('') || '<tr><td colspan="7"><div class="empty" style="height:14vh">该周无匹配单号明细</div></td></tr>';
      tbl = `${filterBar}<div class="tw"><table><thead><tr><th>账号</th><th>成员</th><th>类型</th><th>状态</th><th class="n">周发布 (环比)</th><th class="n">周曝光 (环比)</th><th class="n">周涨粉</th></tr></thead><tbody>${rows}</tbody></table></div>${filtered.length > 200 ? `<p class="fine">当前展示前 200 个号，请使用上方成员/类型筛选查看其余账号。</p>` : ''}`;
    }

    return `<div class="tm-bar">
        <div class="tm-bar-l">
          ${modeTabs}
          <select class="tm-sel" id="tm-wk-pick">${weekOpts}</select>
          <span class="mpill">统计窗口：${esc(d.window?.fullLabel || '')} · 环比对比 ${esc(d.prevWindow?.label || '')}</span>
        </div>
        <div class="tm-bar-r">
          <button type="button" class="btn" id="tm-wk-copy">复制团队周报</button>
        </div>
      </div>
      ${invCards}
      <div class="sec"><div class="sec-l"><h2>每周三维明细与上周环比</h2><span class="sec-sub">周期严格按上海时间上周六 00:00 至本周五 23:59</span></div></div>
      <div class="panel">
        <div class="ctabs" style="margin:0 0 14px">${viewTabs}</div>
        ${tbl}
      </div>`;
  }

  function renderRankings(S, rerender) {
    const k = `${state.rankPeriod}|${state.rankKey}|${state.rankMetric}|${state.rankAccountType}`;
    const qs = new URLSearchParams({ period: state.rankPeriod, metric: state.rankMetric });
    if (state.rankKey) qs.set('key', state.rankKey);
    if (state.rankAccountType && state.rankAccountType !== 'all') qs.set('accountType', state.rankAccountType);
    const slot = loadSlot('rankings', k, `/api/team/rankings?${qs.toString()}`, rerender);
    const d = slot.loadedKey === k ? slot.data : null;

    const periodTabs = `<div class="ctabs" style="margin:0">
      <button type="button" class="ct ${state.rankPeriod === 'week' ? 'on' : ''}" data-tm-rk-period="week">周榜（周六~周五）</button>
      <button type="button" class="ct ${state.rankPeriod === 'month' ? 'on' : ''}" data-tm-rk-period="month">月榜（自然月）</button>
    </div>`;
    const metricTabs = [
      ['impressions', '按总曝光'],
      ['followerGrowth', '按净涨粉'],
      ['postsCount', '按发布数'],
      ['avgImpressions', '按单号均曝光'],
    ].map(([k2, lab]) => `<button type="button" class="ct ${state.rankMetric === k2 ? 'on' : ''}" data-tm-rk-metric="${k2}">${lab}</button>`).join('');

    if (!d) {
      return `<div class="tm-bar"><div class="tm-bar-l">${periodTabs}</div></div>${renderSlotFallback(slot, 'rankings', '正在加载排行榜…')}`;
    }

    const opts = (d.periodOptions || []).map(p => `<option value="${esc(p.key)}" ${p.key === d.window?.key ? 'selected' : ''}>${esc(p.label)}${p.tag ? ` · ${esc(p.tag)}` : ''}</option>`).join('');

    const rkCtx = d.periodKind === 'month'
      ? (d.window?.key ? { month: d.window.key } : { range: 'this_month' })
      : (d.window?.from ? { week: d.window.from } : { range: 'last_week' });
    const podium = renderPodium(d, rkCtx);

    const boardTabs = [
      ['owner', `人员排名（${(d.ownerRanking || []).length}）`],
      ['account', `单账号排名（${(d.accountRanking || []).length}）`],
      ['type', `账号类型排名（${(d.typeRanking || []).length}）`],
    ].map(([k2, lab]) => `<button type="button" class="ct ${state.rankTab === k2 ? 'on' : ''}" data-tm-rk-tab="${k2}">${lab}</button>`).join('');

    let boardHtml = '';
    if (state.rankTab === 'owner') {
      const rows = (d.ownerRanking || []).map(r => `<tr>
        <td><b>#${r.rank}</b> ${rankDeltaBadge(r.rankDelta, r.prevRank)}</td>
        <td>${ownerLink(r.owner, rkCtx)}</td>
        <td class="n">${fmt(r.totalAccounts)}（正常 ${fmt(r.activeCount)} / 冻 ${fmt(r.frozenCount)}）</td>
        <td class="n"><b>${numText(r.impressions, '未获取')}</b></td>
        <td class="n">${numText(r.avgImpressions)}</td>
        <td class="n">${growthHtml(r.followerGrowth)}</td>
        <td class="n">${fmt(r.postsCount)}</td>
        <td class="n">${momChip(r.metricMom) || '<span style="color:var(--t3)">–</span>'}</td>
      </tr>`).join('') || '<tr><td colspan="8"><div class="empty" style="height:14vh">暂无人员排名数据</div></td></tr>';
      boardHtml = `<div class="tw"><table><thead><tr><th>排名</th><th>成员</th><th class="n">在管账号</th><th class="n">总曝光</th><th class="n">单号均曝光</th><th class="n">净涨粉</th><th class="n">发布条数</th><th class="n">主指标环比</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (state.rankTab === 'account') {
      const availTypes = d.availableTypes || [];
      const extraTypeOpt = state.rankAccountType !== 'all' && !availTypes.includes(state.rankAccountType)
        ? `<option value="${esc(state.rankAccountType)}" selected>${esc(state.rankAccountType)}（本期无数据）</option>`
        : '';
      const typeOpts = availTypes.map(t => `<option value="${esc(t)}" ${state.rankAccountType === t ? 'selected' : ''}>${esc(t)}</option>`).join('') + extraTypeOpt;
      const typeFilter = `<div style="margin-bottom:10px;display:flex;align-items:center;gap:8px">
        <select class="tm-sel" id="tm-rk-type-filter"><option value="all">全部账号类型</option>${typeOpts}</select>
        <span class="fine" style="margin:0">展示前 100 名 · 当前按 ${esc(metricLabel(d.metric === 'avgImpressions' ? 'impressions' : d.metric))} 降序</span>
      </div>`;
      const rows = (d.accountRanking || []).slice(0, 100).map(a => `<tr>
        <td><b>#${a.rank}</b> ${rankDeltaBadge(a.rankDelta, a.prevRank)}</td>
        <td>${accountLinkCell(a, '', rkCtx)}</td>
        <td>${ownerLink(a.owner, rkCtx)}</td>
        <td>${Editorial.groupPill(a.accountType)}</td>
        <td>${healthChip(a)}</td>
        <td class="n"><b>${numText(a.impressions, '未获取')}</b></td>
        <td class="n">${growthHtml(a.followerGrowth)}</td>
        <td class="n">${fmt(a.postsCount)}</td>
        <td class="n">${momChip(a.metricMom) || '<span style="color:var(--t3)">–</span>'}</td>
      </tr>`).join('') || '<tr><td colspan="9"><div class="empty" style="height:14vh">暂无单账号排名</div></td></tr>';
      boardHtml = `${typeFilter}<div class="tw"><table><thead><tr><th>排名</th><th>账号</th><th>成员</th><th>类型</th><th>状态</th><th class="n">曝光</th><th class="n">涨粉</th><th class="n">发布</th><th class="n">环比</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else {
      const rows = (d.typeRanking || []).map(t => `<tr>
        <td><b>#${t.rank}</b> ${rankDeltaBadge(t.rankDelta, t.prevRank)}</td>
        <td>${Editorial.groupPill(t.accountType)}</td>
        <td class="n">${fmt(t.totalAccounts)}</td>
        <td class="n">${t.frozenCount ? `<b style="color:var(--crit)">${t.frozenRate}%</b> (${fmt(t.frozenCount)})` : '0%'}</td>
        <td class="n"><b>${numText(t.impressions, '未获取')}</b></td>
        <td class="n">${numText(t.avgImpressions)}</td>
        <td class="n">${growthHtml(t.followerGrowth)}</td>
        <td class="n">${fmt(t.postsCount)}</td>
        <td class="n">${momChip(t.metricMom) || '<span style="color:var(--t3)">–</span>'}</td>
      </tr>`).join('') || '<tr><td colspan="9"><div class="empty" style="height:14vh">暂无类型排名</div></td></tr>';
      boardHtml = `<div class="tw"><table><thead><tr><th>排名</th><th>账号类型</th><th class="n">账号数</th><th class="n">冻结率</th><th class="n">总曝光</th><th class="n">单号均曝光</th><th class="n">净涨粉</th><th class="n">发布条数</th><th class="n">环比</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }

    return `<div class="tm-bar">
        <div class="tm-bar-l">
          ${periodTabs}
          <select class="tm-sel" id="tm-rk-pick">${opts}</select>
          <span class="mpill">${esc(d.window?.fullLabel || '')}</span>
        </div>
        <div class="tm-bar-r"><div class="ctabs" style="margin:0">${metricTabs}</div></div>
      </div>
      ${podium}
      <div class="panel">
        <div class="ctabs" style="margin:0 0 14px">${boardTabs}</div>
        ${boardHtml}
      </div>`;
  }

  function renderImportWizard() {
    if (!state.importOpen) return '';
    const pre = state.importPreview;
    let preHtml = '';
    if (pre) {
      const s = pre.summary || {};
      const errItems = (pre.items || []).filter(i => i.action === 'error' || i.action === 'duplicate');
      const okCount = (s.createCount || 0) + (s.updateCount || 0) + (s.linkPersonalCount || 0);
      preHtml = `<div style="margin-top:12px;padding:12px 14px;border-radius:12px;background:#fff;border:1px solid var(--line)">
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px">
          <span class="st-chip published"><i>+</i>预计新增 ${fmt(s.createCount)}</span>
          <span class="st-chip scheduled"><i>↻</i>更新覆盖 ${fmt(s.updateCount)}</span>
          <span class="st-chip published"><i>联</i>关联个人号 ${fmt(s.linkPersonalCount)}</span>
          ${s.duplicateCount ? `<span class="st-chip awaiting_user"><i>重</i>重复跳过 ${fmt(s.duplicateCount)}</span>` : ''}
          ${s.errorCount ? `<span class="st-chip failed"><i>${ico('x', { size: 11, stroke: 2.3 })}</i>错误跳过 ${fmt(s.errorCount)}</span>` : ''}
        </div>
        ${errItems.length ? `<div class="tw" style="max-height:180px;overflow:auto;margin-bottom:10px"><table><thead><tr><th>文件行号</th><th>原内容</th><th>原因</th></tr></thead><tbody>${errItems.map(e => `<tr><td>第 ${e.lineNo} 行</td><td>${esc(e.rawHandle || e.handle || '–')}</td><td style="color:var(--crit)">${esc((e.errors || []).join('；'))}</td></tr>`).join('')}</tbody></table></div>` : ''}
        <div style="display:flex;gap:8px;align-items:center">
          <button type="button" class="btn pri" id="tm-imp-commit" ${okCount === 0 ? 'disabled' : ''}>第二步：确认导入 ${okCount} 个账号</button>
          <span class="fine" style="margin:0">关联已有账号时自动保留原有昵称与备注</span>
        </div>
      </div>`;
    }
    return `<div class="tm-box">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px">
        <h4 style="margin:0">批量导入向导（支持标准 CSV 文件或直接从 Excel 复制粘贴）</h4>
        <div style="display:flex;gap:8px;align-items:center">
          <a class="btn" href="/api/team/template.csv" download>下载标准模板 (.csv)</a>
          <label class="btn" style="cursor:pointer">选择 CSV 文件<input type="file" id="tm-imp-file" accept=".csv,.tsv,.txt" style="display:none"></label>
          <button type="button" class="btn" id="tm-imp-close">收起</button>
        </div>
      </div>
      <div class="fine" style="margin:0 0 8px">必填列：<b>handle</b>（用户名或 X 主页链接）、<b>owner</b>（归属成员）、<b>account_type</b>（账号类型）；选填：display_name、added_at（YYYY-MM-DD）、tags（用 | 分隔）、status（ok/warming/suspended）、note。</div>
      <textarea class="tm-textarea" id="tm-imp-text" placeholder="可点击上方「选择 CSV 文件」，或直接把 Excel / 飞书表格多行粘贴到这里…">${esc(state.importText)}</textarea>
      <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
        <button type="button" class="btn pri" id="tm-imp-preview">第一步：预检数据</button>
        <button type="button" class="btn" id="tm-imp-clear">清空内容</button>
      </div>
      ${preHtml}
    </div>`;
  }

  function renderAddForm(defaultOwner) {
    if (!state.addOpen) return '';
    return `<div class="tm-box">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px"><h4 style="margin:0">添加单个团队账号</h4><button type="button" class="btn" id="tm-add-close">收起</button></div>
      <div class="tm-edit-grid">
        <label>用户名 / 主页链接 *<input class="tm-inp" id="tm-add-handle" placeholder="@handle 或 https://x.com/..." style="min-width:0"></label>
        <label>归属成员 *<input class="tm-inp" id="tm-add-owner" value="${esc(defaultOwner)}" style="min-width:0"></label>
        <label>账号类型 *<input class="tm-inp" id="tm-add-type" placeholder="如：短剧 / AI / 资讯" style="min-width:0"></label>
        <label>账号名称<input class="tm-inp" id="tm-add-name" placeholder="选填" style="min-width:0"></label>
        <label>入组日期<input class="tm-inp" id="tm-add-date" type="date" style="min-width:0"></label>
        <label>标签（|分隔）<input class="tm-inp" id="tm-add-tags" placeholder="重点号|英文" style="min-width:0"></label>
        <label>初始状态<select class="tm-sel" id="tm-add-status"><option value="ok">正常运营</option><option value="warming">养号中</option><option value="suspended">冻结/封禁</option></select></label>
        <label>备注<input class="tm-inp" id="tm-add-note" placeholder="选填" style="min-width:0"></label>
      </div>
      <div style="margin-top:10px;display:flex;gap:8px"><button type="button" class="btn pri" id="tm-add-submit">保存并后台探活</button></div>
    </div>`;
  }

  function renderAccounts(S, rerender) {
    const k = `${state.acctOwner}|${state.acctType}|${state.acctHealth}|${state.acctSearch}|${state.acctPage}`;
    const qs = new URLSearchParams({ page: String(state.acctPage), pageSize: '50' });
    if (state.acctOwner !== 'all') qs.set('owner', state.acctOwner);
    if (state.acctType !== 'all') qs.set('accountType', state.acctType);
    if (state.acctHealth !== 'all') qs.set('health', state.acctHealth);
    if (state.acctSearch.trim()) qs.set('search', state.acctSearch.trim());
    const slot = loadSlot('accounts', k, `/api/team/accounts?${qs.toString()}`, rerender);
    const d = slot.data;
    const isStale = slot.loadedKey !== k;
    const defaultOwner = d?.viewerOwner || d?.config?.selfOwnerName || S?.teamConfig?.selfOwnerName || '我';

    const topActions = `<div class="tm-bar">
      <div class="tm-bar-l">
        <button type="button" class="btn pri" id="tm-toggle-import">${state.importOpen ? '收起批量导入' : '批量导入 (CSV / Excel)'}</button>
        <a class="btn" href="/api/team/template.csv" download>下载标准模板</a>
        <button type="button" class="btn" id="tm-toggle-add">${state.addOpen ? '收起添加' : '+ 单个添加'}</button>
        <a class="btn" href="${esc(exportUrl())}" download>导出当前名单 CSV</a>
      </div>
      <div class="tm-bar-r">
        <button type="button" class="btn" data-ops-sync="team" ${S?.ops?.running ? 'disabled' : ''}>${S?.ops?.running ? '采集中…' : '采集团队账号'}</button>
      </div>
    </div>`;

    if (!d) {
      return `${topActions}${renderImportWizard()}${renderAddForm(defaultOwner)}${renderSlotFallback(slot, 'accounts', '正在加载团队名单…')}`;
    }

    const c = d.counts || {};
    const healthTabs = [
      ['all', `全部 (${fmt(c.all)})`],
      ['active', `正常 (${fmt(c.active)})`],
      ['warming', `养号 (${fmt(c.warming)})`],
      ['frozen', `冻结 (${fmt(c.frozen)})`],
      ['abnormal', `异常 (${fmt(c.abnormal)})`],
      ['removed', `已移出归档 (${fmt(c.removed)})`],
    ].map(([k2, lab]) => `<button type="button" class="ct ${state.acctHealth === k2 ? 'on' : ''}" data-tm-ac-health="${k2}">${lab}</button>`).join('');

    const ownerOpts = (d.facets?.owners || []).map(o => `<option value="${esc(o)}" ${state.acctOwner === o ? 'selected' : ''}>${esc(o)}</option>`).join('');
    const typeOpts = (d.facets?.accountTypes || []).map(t => `<option value="${esc(t)}" ${state.acctType === t ? 'selected' : ''}>${esc(t)}</option>`).join('');

    const selCount = state.acctSelected.size;
    const batchBar = selCount > 0 ? `<div class="tm-batch-bar">
      <b>已勾选 ${selCount} 个账号</b>
      <input class="tm-inp" id="tm-batch-owner" placeholder="批量改成员（留空不变）" style="min-width:140px;padding:4px 9px">
      <input class="tm-inp" id="tm-batch-type" placeholder="批量改类型（留空不变）" style="min-width:140px;padding:4px 9px">
      <select class="tm-sel" id="tm-batch-status" style="padding:4px 9px"><option value="">状态不变</option><option value="ok">设为正常</option><option value="warming">设为养号</option><option value="suspended">设为冻结</option><option value="paused">设为暂搁</option></select>
      <button type="button" class="btn pri" id="tm-batch-apply" style="padding:5px 12px">应用修改</button>
      <button type="button" class="btn" id="tm-batch-remove" style="padding:5px 12px;color:var(--crit)">批量移出团队</button>
      <button type="button" class="btn" id="tm-batch-clear" style="padding:5px 10px">取消全选</button>
    </div>` : '';

    const pageRows = d.rows || [];
    const selectableRows = pageRows.filter(r => r.status !== 'removed');
    const allPageChecked = !isStale && selectableRows.length > 0 && selectableRows.every(r => state.acctSelected.has(r.handle));
    const tbody = pageRows.map(r => {
      const checked = state.acctSelected.has(r.handle);
      const tagsHtml = (r.tags || []).map(t => `<span class="tm-tag">${esc(t)}</span>`).join('');
      const isRemoved = r.status === 'removed';
      const xUrl = `https://x.com/${encodeURIComponent(r.handle)}`;
      const acctCell = isRemoved
        ? `<div class="tm-acct-cell"><b>${esc(r.displayName || `@${r.handle}`)}</b><a class="tm-ext-a" href="${xUrl}" target="_blank" rel="noopener noreferrer" title="打开 X 主页">↗</a></div><div class="fine">@${esc(r.handle)} · 已移出归档</div>`
        : accountLinkCell(r, '', { range: 'this_week' });
      const ownerCell = isRemoved ? `<span style="color:var(--t2)">${esc(r.owner)}</span>` : ownerLink(r.owner, { range: 'this_week' });
      const mainRow = `<tr>
        <td style="width:32px"><input type="checkbox" data-tm-sel="${esc(r.handle)}" ${checked ? 'checked' : ''} ${isRemoved || isStale ? 'disabled' : ''}></td>
        <td>${acctCell}</td>
        <td>${ownerCell}</td>
        <td>${Editorial.groupPill(r.accountType)}</td>
        <td>${healthChip(r)}${r.statusDetail ? `<div class="fine">${esc(r.statusDetail)}</div>` : ''}</td>
        <td>${esc(r.addedAt || '–')}</td>
        <td><div class="tm-tags">${tagsHtml || '<span style="color:var(--t3)">–</span>'}</div></td>
        <td><span class="fine" style="margin:0">${esc(r.note || '–')}</span></td>
        <td style="text-align:right;white-space:nowrap">
          ${r.status !== 'removed' ? `<button type="button" class="btn" data-tm-edit="${esc(r.handle)}" style="padding:4px 9px;font-size:12px">${state.editingHandle === r.handle ? '取消' : '编辑'}</button> <button type="button" class="btn" data-tm-probe="${esc(r.handle)}" style="padding:4px 9px;font-size:12px">探活</button>` : '<span class="fine">已归档</span>'}
        </td>
      </tr>`;

      if (state.editingHandle !== r.handle) return mainRow;
      return mainRow + `<tr class="tm-edit-row"><td colspan="9">
        <div class="tm-edit-grid">
          <label>归属成员<input class="tm-inp" id="tm-ed-owner" value="${esc(r.owner)}" style="min-width:0"></label>
          <label>账号类型<input class="tm-inp" id="tm-ed-type" value="${esc(r.accountType === '未分类' ? '' : r.accountType)}" style="min-width:0"></label>
          <label>账号名称<input class="tm-inp" id="tm-ed-name" value="${esc(r.displayName)}" style="min-width:0"></label>
          <label>入组日期<input class="tm-inp" id="tm-ed-date" type="date" value="${esc(r.addedAt)}" style="min-width:0"></label>
          <label>标签（|分隔）<input class="tm-inp" id="tm-ed-tags" value="${esc(r.tagsText)}" style="min-width:0"></label>
          <label>状态<select class="tm-sel" id="tm-ed-status">
            <option value="" selected>保持当前状态（${esc(r.healthLabel)} · ${esc(r.status)}）</option>
            <option value="ok">设为正常运营</option>
            <option value="warming">设为养号中</option>
            <option value="suspended">设为冻结/封禁</option>
            <option value="dead">设为已停用</option>
            ${r.isPersonal ? '' : '<option value="paused">设为暂搁</option>'}
          </select></label>
          <label>备注<input class="tm-inp" id="tm-ed-note" value="${esc(r.note)}" style="min-width:0"></label>
          <div><button type="button" class="btn pri" id="tm-ed-save" data-handle="${esc(r.handle)}" style="width:100%">保存修改</button></div>
        </div>
        ${r.isPersonal ? '<div class="fine" style="margin:6px 0 0">提示：如需从团队统计中移除该账号，请勾选后使用「批量移出团队」。</div>' : ''}
      </td></tr>`;
    }).join('') || '<tr><td colspan="9"><div class="empty" style="height:16vh">当前筛选条件下没有账号</div></td></tr>';

    const pager = `<div class="tm-pager">
      <span>共 ${fmt(d.total)} 个账号 · 第 ${d.page} / ${d.totalPages} 页${isStale ? ' · 正在更新列表…' : ''}</span>
      <div style="display:flex;gap:6px">
        <button type="button" class="btn" data-tm-page="${d.page - 1}" ${d.page <= 1 || isStale ? 'disabled' : ''}>上一页</button>
        <button type="button" class="btn" data-tm-page="${d.page + 1}" ${d.page >= d.totalPages || isStale ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

    return `${topActions}
      ${renderImportWizard()}
      ${renderAddForm(defaultOwner)}
      <div class="panel">
        <div class="tm-bar" style="margin:0 0 12px">
          <div class="tm-bar-l"><div class="ctabs" style="margin:0">${healthTabs}</div></div>
          <div class="tm-bar-r">
            <select class="tm-sel" id="tm-ac-owner"><option value="all">全部成员</option>${ownerOpts}</select>
            <select class="tm-sel" id="tm-ac-type"><option value="all">全部类型</option>${typeOpts}</select>
            <input class="tm-inp" id="tm-ac-search" value="${esc(state.acctSearch)}" placeholder="搜用户名/名称/标签/备注…">
          </div>
        </div>
        ${slot.error ? `<div class="fine" style="color:var(--crit);margin-bottom:8px">刷新失败：${esc(slot.error)} <button type="button" class="btn" data-tm-retry="accounts" style="padding:2px 8px;font-size:12px">重试</button></div>` : ''}
        ${batchBar}
        <div class="tw" style="${isStale ? 'opacity:.55;pointer-events:none;transition:opacity .12s' : ''}"><table><thead><tr>
          <th style="width:32px"><input type="checkbox" id="tm-sel-all" ${allPageChecked ? 'checked' : ''} ${selectableRows.length === 0 || isStale ? 'disabled' : ''}></th>
          <th>账号</th><th>归属成员</th><th>账号类型</th><th>状态</th><th>入组日期</th><th>标签</th><th>备注</th><th style="text-align:right">操作</th>
        </tr></thead><tbody>${tbody}</tbody></table></div>
        ${pager}
      </div>`;
  }

  function renderSystemSection(S, foldAttr, { standalone = false } = {}) {
    const cfg = S.teamConfig || { selfOwnerName: '我', teamDayCap: 600, frozenCheckDays: 7 };
    const pool = S.observers || { mode: 'local_chrome', total: 0, enabledCount: 0, readyCount: 0, items: [] };
    const obsLogin = state.obsLoginStatus || S.observerLogin || { supported: false, state: 'idle', message: '' };
    const isWaitingLogin = obsLogin.state === 'waiting';
    const expiredCount = (pool.items || []).filter(i => i.state === 'auth_expired').length;
    const modeChip = expiredCount > 0
      ? `<span class="st-chip failed"><i>!</i>${expiredCount} 个观察号会话过期，请更新 Cookie</span>`
      : (pool.mode === 'pool'
        ? `<span class="st-chip published"><i>${ico('check', { size: 11, stroke: 2.3 })}</i>观察号池（可用 ${pool.readyCount} / 总 ${pool.total}）</span>`
        : `<span class="st-chip idle"><i>本</i>本机 Chrome 单会话</span>`);

    const obsList = (pool.items || []).map(obs => {
      const chipMap = {
        ready: ['published', ico('check', { size: 11, stroke: 2.3 }), '可用'],
        cooldown: ['awaiting_user', ico('clock', { size: 11 }), `冷却剩 ${Math.ceil((obs.cooldownSecondsLeft || 0) / 60)}m`],
        auth_expired: ['failed', ico('x', { size: 11, stroke: 2.3 }), '会话过期'],
        disabled: ['idle', ico('pause', { size: 10 }), '已停用'],
      };
      const [cls, icon, lab] = chipMap[obs.state] || ['idle', '?', obs.stateLabel || obs.state];
      return `<div class="obs-row">
        <div class="obs-row-l">
          <span class="st-chip ${cls}"><i>${icon}</i>${esc(lab)}</span>
          <b>${esc(obs.label)}</b>
          <span class="fine" style="margin:0">token ${esc(obs.authTokenMask)} · 今日 ${fmt(obs.todayCalls)} 次${obs.proxy ? ` · 代理 ${esc(obs.proxy)}` : ''}</span>
          ${obs.lastError ? `<span class="fine" style="margin:0;color:var(--crit)">${esc(obs.lastError)}</span>` : ''}
        </div>
        <div class="obs-row-r">
          <button type="button" class="btn" data-obs-test="${esc(obs.id)}" style="padding:4px 9px;font-size:12px">测连通</button>
          ${obs.state === 'cooldown' || obs.state === 'auth_expired' ? `<button type="button" class="btn" data-obs-reset="${esc(obs.id)}" style="padding:4px 9px;font-size:12px">重置状态</button>` : ''}
          <button type="button" class="btn" data-obs-toggle="${esc(obs.id)}" data-enabled="${obs.enabled ? '1' : '0'}" style="padding:4px 9px;font-size:12px">${obs.enabled ? '停用' : '启用'}</button>
          <button type="button" class="btn" data-obs-del="${esc(obs.id)}" style="padding:4px 9px;font-size:12px;color:var(--crit)">删除</button>
        </div>
      </div>`;
    }).join('') || '<div class="fine" style="margin:4px 0 10px">尚未添加观察号，当前自动使用本机 Chrome 登录会话。添加 2 个以上观察号后即可自动轮询防 429 限流，并在 Linux VPS 无浏览器运行。</div>';

    const browserLoginBar = isWaitingLogin
      ? `<div class="obs-login-banner waiting">
          <div class="olb-l"><span class="spin-dot"></span><span><b>等待你在弹出的独立浏览器窗口里登录 X…</b> 登录成功后会自动保存凭证并关闭该窗口。</span></div>
          <button type="button" class="btn sm" id="obs-browser-cancel">取消登录</button>
        </div>`
      : (obsLogin.state === 'captured' && obsLogin.message
        ? `<div class="obs-login-banner ok">${ico('shield-check', { size: 15 })}<span>${esc(obsLogin.message)}</span></div>`
        : '');

    const obsGuideModal = state.obsGuideOpen
      ? `<div class="modal-mask" id="obs-guide-mask" role="dialog" aria-modal="true" aria-label="如何添加只读观察号">
          <div class="modal-card obs-guide-modal">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px">
              <h3 style="margin:0">怎么添加只读观察号？</h3>
              <button type="button" class="ico-btn" id="obs-guide-close" aria-label="关闭">${ico('x', { size: 16 })}</button>
            </div>
            <div class="modal-sub">建议使用非主力小号，系统仅读取公开数据，绝不自动发帖或互动。</div>
            <div class="obs-guide-block">
              <div class="ogb-hd">方式一：本机一键浏览器登录（最简单，推荐）</div>
              <p>先在表单填好「观察号备注名」（可选代理），直接点击<b>「打开浏览器登录获取」</b>。系统会弹出一个<b>全新的独立空白 Chrome 窗口</b>（不会影响你平时的浏览器），你在新窗口登录 X 后，凭证会自动获取并加密保存，窗口自动关闭。</p>
            </div>
            <div class="obs-guide-block">
              <div class="ogb-hd">方式二：手动从浏览器开发者工具复制（远程 / VPS 通用）</div>
              <ol>
                <li>在浏览器打开并登录 <b>https://x.com</b>，按 <b>F12</b>（Mac 按 <b>⌘ + ⌥ + I</b>）打开开发者工具。</li>
                <li>切到顶部 <b>Application（应用）</b> → 左侧 <b>Cookies</b> → 点击 <b>https://x.com</b>。</li>
                <li>在列表中分别找到 <b>auth_token</b> 和 <b>ct0</b> 两行，双击它们的 Value 列复制粘贴到表单即可。</li>
              </ol>
              <div class="fine" style="margin:6px 0 0">提示：<code>auth_token</code> 属于浏览器加密保护的 HttpOnly Cookie，所以在控制台执行 <code>document.cookie</code> 是查不到的，必须从 Application → Cookies 里复制。</div>
            </div>
            <div class="obs-guide-block">
              <div class="ogb-hd">方式三：粘贴 Cookie 插件导出的 JSON 自动提取</div>
              <textarea class="inp" id="obs-json-paste" rows="3" style="height:auto;padding:8px 10px;font-family:var(--font-mono);font-size:12px" placeholder="把 Cookie-Editor / EditThisCookie 导出的 JSON 粘贴到这里，点下方按钮自动填入 auth_token 和 ct0"></textarea>
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px">
                <button type="button" class="btn sm pri" id="obs-json-apply">提取并填入表单</button>
              </div>
            </div>
          </div>
        </div>`
      : '';

    const obsBoxHtml = `<div class="tm-box" style="margin-bottom:0">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h4 style="margin:0">只读观察号轮询池（observers.json · 600 权限本地保存，永不回显明文）</h4>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          ${modeChip}
          <button type="button" class="guide-pill" id="obs-guide-open" title="查看观察号分步添加教程">${ico('circle-help', { size: 13 })}<span>怎么添加？</span></button>
        </div>
      </div>
      ${obsList}
      ${browserLoginBar}
      <div class="tm-edit-grid" style="margin-top:10px">
        <label>观察号备注名 *<input class="tm-inp" id="obs-label" placeholder="如：观察号 1" style="min-width:0"></label>
        <label>auth_token *<input class="tm-inp" id="obs-token" type="password" autocomplete="off" placeholder="X Cookie auth_token" style="min-width:0"></label>
        <label>ct0 *<input class="tm-inp" id="obs-ct0" type="password" autocomplete="off" placeholder="X Cookie ct0" style="min-width:0"></label>
        <label>独立代理（选填）<input class="tm-inp" id="obs-proxy" placeholder="http://127.0.0.1:7890" style="min-width:0"></label>
        <div style="display:flex;gap:8px;align-items:flex-end">
          <button type="button" class="btn pri" id="obs-add" style="flex:1">+ 添加观察号</button>
        </div>
      </div>
      <div class="obs-quick-bar">
        <button type="button" class="btn sm" id="obs-browser-login" ${!obsLogin.supported || isWaitingLogin ? 'disabled' : ''} data-tip="${obsLogin.supported ? '拉起一个全新独立临时 Chrome 窗口让你登录 X，登录成功后自动读取 auth_token 与 ct0 并关闭窗口，不串号' : '当前运行环境未检测到本机桌面 Chrome，请点右上角「怎么添加？」按步骤粘贴'}">
          ${ico('arrow-up-right', { size: 13 })}<span>${isWaitingLogin ? '正在等待浏览器登录…' : '打开浏览器登录并自动获取'}</span>
        </button>
        <span class="fine" style="margin:0">${obsLogin.supported ? '无需手动找 Cookie：点左侧按钮弹独立窗口登录 X 即可自动入池，不会影响你平时的 Chrome' : '远程/无桌面环境不支持弹窗登录，请点右上角「怎么添加？」手动复制或粘贴 JSON'}</span>
      </div>
    </div>`;

    const baseCfgBox = `<div class="tm-box" style="margin-bottom:14px">
      <h4>团队基础口径与配额</h4>
      <div class="tm-edit-grid">
        <label>团队中我的显示名<input class="tm-inp" id="tm-cfg-self" value="${esc(cfg.selfOwnerName)}" style="min-width:0"></label>
        <label>团队每日采集调用上限<input class="tm-inp" id="tm-cfg-cap" type="number" min="50" max="5000" value="${esc(cfg.teamDayCap)}" style="min-width:0"></label>
        <label>冻结号复查间隔（天）<input class="tm-inp" id="tm-cfg-frozen" type="number" min="1" max="60" value="${esc(cfg.frozenCheckDays)}" style="min-width:0"></label>
        <div style="display:flex;gap:8px">
          <button type="button" class="btn pri" id="tm-cfg-save">保存团队配置</button>
          <button type="button" class="btn" data-ops-sync="team" ${S.ops?.running ? 'disabled' : ''}>立即采集团队</button>
        </div>
      </div>
    </div>`;

    // 有观察号会话过期时自动展开折叠卡片，确保显性告警不漏看
    const openAttr = (standalone || expiredCount > 0 || isWaitingLogin) ? `${foldAttr('team-cfg')} open` : foldAttr('team-cfg');
    const teamMcp = S.teamMcp || { serverName: 'x-team-monitor', command: 'node', entryPath: 'mcp-team.mjs', dataDir: '', tools: [] };
    const teamMcpEntry = {
      command: teamMcp.command,
      args: [teamMcp.entryPath],
    };
    if (teamMcp.dataDir) teamMcpEntry.env = { XM_DATA_DIR: teamMcp.dataDir };
    const teamMcpJson = JSON.stringify({ mcpServers: { [teamMcp.serverName]: teamMcpEntry } }, null, 2);
    const teamMcpToolsHtml = (teamMcp.tools || []).map(t => `<div class="mcp-tool"><code>${esc(t.name)}</code><span>${esc(t.description)}</span></div>`).join('');
    const teamMcpPrompt = `请帮我把本地「X 团队数据监控」独立只读 MCP Server（与个人版完全隔离）配置到当前 AI 客户端：\n1. 服务名：${teamMcp.serverName}\n2. 启动命令：${teamMcp.command} ${teamMcp.entryPath}\n3. 环境变量：XM_DATA_DIR=${teamMcp.dataDir}\n配置完成后请调用 get_team_overview 核验连通。`;

    const mainSection = standalone
      ? `<div class="panel" style="padding:18px 20px">${baseCfgBox}${obsBoxHtml}</div>`
      : `<details class="panel cfg-fold" ${openAttr}>
          <summary><div class="cfg-fold-hd"><h3>团队配置与观察号轮询池</h3>${expiredCount > 0 ? `<span class="st-chip failed"><i>!</i>${expiredCount} 个观察号过期</span>` : `<span class="fine" style="margin:0">我的名字：${esc(cfg.selfOwnerName)} · 日限额 ${fmt(cfg.teamDayCap)} · ${pool.mode === 'pool' ? `观察号池 ${pool.readyCount}/${pool.total} 可用` : '本机 Chrome'}</span>`}</div></summary>
          <div class="cfg-fold-body">${baseCfgBox}${obsBoxHtml}</div>
        </details>`;

    return `${mainSection}
    <details class="panel cfg-fold" ${foldAttr('team-mcp')}>
      <summary><div class="cfg-fold-hd"><h3>团队独立 MCP 外部 AI 接入（x-team-monitor）</h3><span class="st-chip published"><i>${ico('check', { size: 11, stroke: 2.3 })}</i>${(teamMcp.tools || []).length || 5} 个团队只读工具 · 与个人 MCP 物理隔离</span></div></summary>
      <div class="cfg-fold-body">
        <div class="fine" style="margin:0 0 8px">专用于全组宏观复盘、周六→周五周报、人员/单号排名与冻结异常归因；与个人版 <code>x-matrix-monitor</code> 物理拆分为两个独立 MCP Server，杜绝 AI 混淆队友账号与你的个人矩阵。</div>
        ${teamMcpToolsHtml ? `<div class="mcp-tools">${teamMcpToolsHtml}</div>` : ''}
        <div class="agent-prompt" style="border-top:0;margin-top:4px;padding-top:0">
          <div class="agent-prompt-bar">
            <span style="font-size:13px;color:var(--t2)"><b>团队 MCP 一键配置</b>（已自动填入本机绝对路径）</span>
            <div class="btns" style="margin:0">
              <button type="button" class="btn pri" data-copy="${esc(teamMcpJson)}">复制团队 MCP JSON</button>
              <button type="button" class="btn" data-copy="${esc(teamMcpPrompt)}">复制「让 AI 接好团队 MCP」提示词</button>
            </div>
          </div>
          <pre>${esc(teamMcpJson)}</pre>
        </div>
      </div>
    </details>
    ${obsGuideModal}`;
  }

  function readCtxFromEl(el) {
    return {
      range: el?.dataset?.tmCtxRange || '',
      week: el?.dataset?.tmCtxWeek || '',
      month: el?.dataset?.tmCtxMonth || '',
    };
  }

  async function handleClick(event, { render, load }) {
    const t = event.target;
    const retryBtn = t.closest('[data-tm-retry]');
    if (retryBtn) {
      const slotName = retryBtn.dataset.tmRetry;
      const slot = state.slots[slotName];
      if (slot) { slot.loadedKey = ''; slot.pendingKey = ''; slot.error = ''; }
      if (slotName === 'member' || slotName === 'accountPosts') syncDrawer();
      else render();
      return true;
    }
    const closeDr = t.closest('[data-tm-dr-close]');
    if (closeDr) {
      closeDrawer();
      // 若本身是带 href 的跳转链接（如个人单帖采样页），返回 false 让浏览器继续跳转
      return !(closeDr.tagName === 'A' && closeDr.getAttribute?.('href'));
    }
    const backBtn = t.closest('[data-tm-dr-back]');
    if (backBtn) {
      openMemberDrawer(backBtn.dataset.tmDrBack, {
        range: state.drawer.range,
        week: state.drawer.week,
        month: state.drawer.month,
      });
      return true;
    }
    const drRange = t.closest('[data-tm-dr-range]');
    if (drRange) {
      state.drawer.range = drRange.dataset.tmDrRange;
      state.drawer.week = '';
      state.drawer.month = '';
      syncDrawer({ resetScroll: true });
      return true;
    }
    const drPsort = t.closest('[data-tm-dr-psort]');
    if (drPsort) {
      state.drawer.postSort = drPsort.dataset.tmDrPsort === 'impressions' ? 'impressions' : 'time';
      syncDrawer({ resetScroll: false });
      return true;
    }
    // 放行外链图标点击，避免误触发外层卡片下钻
    if (t.closest?.('a.tm-ext-a')) return false;
    const openAcct = t.closest('[data-tm-open-account]');
    if (openAcct) {
      const ctx = readCtxFromEl(openAcct);
      openAccountDrawer(openAcct.dataset.tmOpenAccount, {
        owner: openAcct.dataset.tmAcctOwner || state.drawer.owner || '',
        ...ctx,
      });
      return true;
    }
    const openMem = t.closest('[data-tm-open-member]');
    if (openMem) {
      openMemberDrawer(openMem.dataset.tmOpenMember, readCtxFromEl(openMem));
      return true;
    }
    const ovRange = t.closest('[data-tm-ov-range]');
    if (ovRange) { state.overviewRange = ovRange.dataset.tmOvRange; render(); return true; }
    const ovTab = t.closest('[data-tm-ov-tab]');
    if (ovTab) { state.overviewTab = ovTab.dataset.tmOvTab; render(); return true; }
    const ovCm = t.closest('[data-tm-ov-cm]');
    if (ovCm) { state.overviewChartMetric = ovCm.dataset.tmOvCm; render(); return true; }
    const wkMode = t.closest('[data-tm-wk-mode]');
    if (wkMode) { state.weeklyMode = wkMode.dataset.tmWkMode; state.weeklyStart = ''; render(); return true; }
    const wkTab = t.closest('[data-tm-wk-tab]');
    if (wkTab) { state.weeklyTab = wkTab.dataset.tmWkTab; render(); return true; }
    if (t.id === 'tm-wk-copy' && state.slots.weekly.data) {
      try {
        await navigator.clipboard.writeText(buildTeamWeeklyMarkdown(state.slots.weekly.data));
        toast('已复制团队周报 Markdown');
      } catch { toast('复制失败，请检查剪贴板权限'); }
      return true;
    }
    const rkPeriod = t.closest('[data-tm-rk-period]');
    if (rkPeriod) { state.rankPeriod = rkPeriod.dataset.tmRkPeriod; state.rankKey = ''; render(); return true; }
    const rkMetric = t.closest('[data-tm-rk-metric]');
    if (rkMetric) { state.rankMetric = rkMetric.dataset.tmRkMetric; render(); return true; }
    const rkTab = t.closest('[data-tm-rk-tab]');
    if (rkTab) { state.rankTab = rkTab.dataset.tmRkTab; render(); return true; }
    const jumpHealth = t.closest('[data-tm-jump-health]');
    if (jumpHealth) {
      state.acctHealth = jumpHealth.dataset.tmJumpHealth || 'all';
      state.acctOwner = 'all';
      state.acctType = 'all';
      state.acctSearch = '';
      state.acctPage = 1;
      state.acctSelected.clear();
      if (location.hash !== '#/team/accounts') location.hash = '#/team/accounts';
      else render();
      return true;
    }
    const acHealth = t.closest('[data-tm-ac-health]');
    if (acHealth) {
      state.acctHealth = acHealth.dataset.tmAcHealth;
      state.acctPage = 1;
      state.acctSelected.clear();
      render();
      return true;
    }
    const pageBtn = t.closest('[data-tm-page]');
    if (pageBtn && !pageBtn.disabled) {
      state.acctPage = Math.max(1, Number(pageBtn.dataset.tmPage) || 1);
      render();
      return true;
    }
    if (t.id === 'tm-toggle-import' || t.id === 'tm-imp-close') {
      state.importOpen = t.id === 'tm-toggle-import' ? !state.importOpen : false;
      if (state.importOpen) state.addOpen = false;
      render();
      return true;
    }
    if (t.id === 'tm-toggle-add' || t.id === 'tm-add-close') {
      state.addOpen = t.id === 'tm-toggle-add' ? !state.addOpen : false;
      if (state.addOpen) state.importOpen = false;
      render();
      return true;
    }
    if (t.id === 'tm-imp-clear') {
      state.importText = '';
      state.importPreview = null;
      render();
      return true;
    }
    if (t.id === 'tm-imp-preview') {
      const text = ($('#tm-imp-text')?.value || '').trim();
      state.importText = text;
      if (!text) { toast('请先选择 CSV 文件或粘贴表格内容'); return true; }
      t.disabled = true;
      try {
        const res = await postJson('/api/team/accounts', { action: 'preview_import', text });
        state.importPreview = res.preview;
        render();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    if (t.id === 'tm-imp-commit') {
      const text = ($('#tm-imp-text')?.value || state.importText || '').trim();
      if (!text) return true;
      t.disabled = true;
      try {
        const res = await postJson('/api/team/accounts', { action: 'commit_import', text, probe: true });
        const r = res.result || {};
        toast(`导入成功：新增 ${r.createdHandles?.length || 0}、更新 ${r.updatedHandles?.length || 0}、关联个人 ${r.linkedPersonalHandles?.length || 0}`);
        state.importText = '';
        state.importPreview = null;
        state.importOpen = false;
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    if (t.id === 'tm-add-submit') {
      t.disabled = true;
      try {
        await postJson('/api/team/accounts', {
          action: 'add',
          handle: $('#tm-add-handle')?.value || '',
          owner: $('#tm-add-owner')?.value || '',
          account_type: $('#tm-add-type')?.value || '',
          display_name: $('#tm-add-name')?.value || '',
          added_at: $('#tm-add-date')?.value || '',
          tags: $('#tm-add-tags')?.value || '',
          status: $('#tm-add-status')?.value || 'ok',
          note: $('#tm-add-note')?.value || '',
          probe: true,
        });
        toast('已添加到团队名单并开始后台探活');
        state.addOpen = false;
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    const editBtn = t.closest('[data-tm-edit]');
    if (editBtn) {
      const h = editBtn.dataset.tmEdit;
      state.editingHandle = state.editingHandle === h ? '' : h;
      render();
      return true;
    }
    if (t.id === 'tm-ed-save') {
      const handle = t.dataset.handle;
      t.disabled = true;
      try {
        const nextStatus = $('#tm-ed-status')?.value || '';
        const payload = {
          action: 'update',
          handle,
          owner: $('#tm-ed-owner')?.value || '',
          account_type: $('#tm-ed-type')?.value || '',
          display_name: $('#tm-ed-name')?.value || '',
          added_at: $('#tm-ed-date')?.value || '',
          tags: $('#tm-ed-tags')?.value || '',
          note: $('#tm-ed-note')?.value || '',
        };
        if (nextStatus) payload.status = nextStatus;
        await postJson('/api/team/accounts', payload);
        toast(`已保存 @${handle}`);
        state.editingHandle = '';
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    const probeBtn = t.closest('[data-tm-probe]');
    if (probeBtn) {
      probeBtn.disabled = true;
      try {
        await postJson('/api/team/accounts', { action: 'probe', handle: probeBtn.dataset.tmProbe });
        toast(`已触发 @${probeBtn.dataset.tmProbe} 探活`);
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (probeBtn.isConnected) probeBtn.disabled = false; }
      return true;
    }
    if (t.id === 'tm-batch-clear') {
      state.acctSelected.clear();
      render();
      return true;
    }
    if (t.id === 'tm-batch-apply') {
      const handles = [...state.acctSelected];
      const owner = ($('#tm-batch-owner')?.value || '').trim();
      const account_type = ($('#tm-batch-type')?.value || '').trim();
      const status = ($('#tm-batch-status')?.value || '').trim();
      if (!owner && !account_type && !status) { toast('请至少填写一项要批量修改的字段'); return true; }
      t.disabled = true;
      try {
        const res = await postJson('/api/team/accounts', { action: 'batch', batchAction: 'edit', handles, owner, account_type, status });
        toast(`已批量更新 ${res.affected || 0} 个账号`);
        state.acctSelected.clear();
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    if (t.id === 'tm-batch-remove') {
      const handles = [...state.acctSelected];
      if (!handles.length) return true;
      if (!confirm(`确认将已勾选的 ${handles.length} 个账号移出团队名单？`)) return true;
      t.disabled = true;
      try {
        const res = await postJson('/api/team/accounts', { action: 'batch', batchAction: 'remove', handles });
        toast(`已移出 ${res.affected || 0} 个账号`);
        state.acctSelected.clear();
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    if (t.id === 'tm-cfg-save') {
      t.disabled = true;
      try {
        await postJson('/api/team/config', {
          selfOwnerName: ($('#tm-cfg-self')?.value || '').trim(),
          teamDayCap: Number($('#tm-cfg-cap')?.value || 600),
          frozenCheckDays: Number($('#tm-cfg-frozen')?.value || 7),
        });
        toast('已保存团队配置');
        state.overviewFilterOwner = 'all';
        state.weeklyFilterOwner = 'all';
        state.acctOwner = 'all';
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    if (t.closest('#obs-guide-open')) {
      state.obsGuideOpen = true;
      render();
      return true;
    }
    if (t.closest('#obs-guide-close') || t.id === 'obs-guide-mask') {
      state.obsGuideOpen = false;
      render();
      return true;
    }
    if (t.id === 'obs-json-apply') {
      const raw = $('#obs-json-paste')?.value || '';
      const parsed = parseCookieJsonText(raw);
      if (!parsed || (!parsed.authToken && !parsed.ct0)) {
        toast('未识别到 auth_token 或 ct0，请检查复制内容');
        return true;
      }
      state.obsGuideOpen = false;
      render();
      if (parsed.authToken && $('#obs-token')) $('#obs-token').value = parsed.authToken;
      if (parsed.ct0 && $('#obs-ct0')) $('#obs-ct0').value = parsed.ct0;
      toast(parsed.authToken && parsed.ct0 ? '已自动填入 auth_token 与 ct0，点「+ 添加观察号」即可保存' : '已填入部分字段，请补全剩余一项');
      return true;
    }
    if (t.closest('#obs-browser-login')) {
      const btn = t.closest('#obs-browser-login');
      btn.disabled = true;
      try {
        const res = await postJson('/api/observers', {
          action: 'browser_login_start',
          label: ($('#obs-label')?.value || '').trim(),
          proxy: ($('#obs-proxy')?.value || '').trim(),
        });
        state.obsLoginStatus = res.login;
        toast('已弹出独立浏览器窗口，请完成 X 登录');
        render();
        startObsLoginPoll({ render, load });
      } catch (err) {
        toast(err.message);
      } finally {
        if (btn.isConnected) btn.disabled = false;
      }
      return true;
    }
    if (t.closest('#obs-browser-cancel')) {
      try {
        const res = await postJson('/api/observers', { action: 'browser_login_cancel' });
        stopObsLoginPoll();
        state.obsLoginStatus = res.login;
        toast('已取消浏览器登录');
        render();
      } catch (err) { toast(err.message); }
      return true;
    }
    if (t.id === 'obs-add') {
      t.disabled = true;
      try {
        await postJson('/api/observers', {
          action: 'upsert',
          label: ($('#obs-label')?.value || '').trim(),
          authToken: ($('#obs-token')?.value || '').trim(),
          ct0: ($('#obs-ct0')?.value || '').trim(),
          proxy: ($('#obs-proxy')?.value || '').trim(),
          enabled: true,
        });
        toast('已添加只读观察号');
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
      return true;
    }
    const obsTest = t.closest('[data-obs-test]');
    if (obsTest) {
      obsTest.disabled = true;
      try {
        const res = await postJson('/api/observers', { action: 'test', id: obsTest.dataset.obsTest });
        toast(res.ok ? `观察号可用（@${res.user?.screenName || '已登录'}）` : `检测未通过：${res.error || '登录态无效'}`);
        await load();
      } catch (err) { toast(err.message); }
      finally { if (obsTest.isConnected) obsTest.disabled = false; }
      return true;
    }
    const obsReset = t.closest('[data-obs-reset]');
    if (obsReset) {
      obsReset.disabled = true;
      try {
        await postJson('/api/observers', { action: 'reset_cooldown', id: obsReset.dataset.obsReset });
        toast('已重置观察号状态');
        await load();
      } catch (err) { toast(err.message); }
      finally { if (obsReset.isConnected) obsReset.disabled = false; }
      return true;
    }
    const obsToggle = t.closest('[data-obs-toggle]');
    if (obsToggle) {
      obsToggle.disabled = true;
      try {
        const curEnabled = obsToggle.dataset.enabled === '1';
        await postJson('/api/observers', { action: 'upsert', id: obsToggle.dataset.obsToggle, enabled: !curEnabled });
        toast(curEnabled ? '已停用该观察号' : '已启用该观察号');
        await load();
      } catch (err) { toast(err.message); }
      finally { if (obsToggle.isConnected) obsToggle.disabled = false; }
      return true;
    }
    const obsDel = t.closest('[data-obs-del]');
    if (obsDel) {
      if (!confirm('确认删除该观察号？')) return true;
      obsDel.disabled = true;
      try {
        await postJson('/api/observers', { action: 'remove', id: obsDel.dataset.obsDel });
        toast('已删除观察号');
        await load();
      } catch (err) { toast(err.message); }
      finally { if (obsDel.isConnected) obsDel.disabled = false; }
      return true;
    }
    return false;
  }

  function handleChange(event, { render }) {
    const t = event.target;
    if (t.id === 'tm-md-owner') {
      openMemberDrawer(t.value, {
        range: state.drawer.range,
        week: state.drawer.week,
        month: state.drawer.month,
      });
      return true;
    }
    if (t.id === 'tm-ov-f-owner') { state.overviewFilterOwner = t.value; render(); return true; }
    if (t.id === 'tm-ov-f-type') { state.overviewFilterType = t.value; render(); return true; }
    if (t.id === 'tm-ov-f-health') { state.overviewFilterHealth = t.value; render(); return true; }
    if (t.id === 'tm-ov-sort') { state.overviewSort = t.value; render(); return true; }
    if (t.id === 'tm-wk-pick') { state.weeklyStart = t.value; render(); return true; }
    if (t.id === 'tm-wk-f-owner') { state.weeklyFilterOwner = t.value; render(); return true; }
    if (t.id === 'tm-wk-f-type') { state.weeklyFilterType = t.value; render(); return true; }
    if (t.id === 'tm-rk-pick') { state.rankKey = t.value; render(); return true; }
    if (t.id === 'tm-rk-type-filter') { state.rankAccountType = t.value; render(); return true; }
    if (t.id === 'tm-ac-owner') { state.acctOwner = t.value; state.acctPage = 1; state.acctSelected.clear(); render(); return true; }
    if (t.id === 'tm-ac-type') { state.acctType = t.value; state.acctPage = 1; state.acctSelected.clear(); render(); return true; }
    if (t.id === 'tm-sel-all') {
      const curKey = `${state.acctOwner}|${state.acctType}|${state.acctHealth}|${state.acctSearch}|${state.acctPage}`;
      if (state.slots.accounts.loadedKey !== curKey) return true;
      const rows = (state.slots.accounts.data?.rows || []).filter(r => r.status !== 'removed');
      if (t.checked) rows.forEach(r => state.acctSelected.add(r.handle));
      else rows.forEach(r => state.acctSelected.delete(r.handle));
      render();
      return true;
    }
    if (t.dataset?.tmSel) {
      const curKey = `${state.acctOwner}|${state.acctType}|${state.acctHealth}|${state.acctSearch}|${state.acctPage}`;
      if (state.slots.accounts.loadedKey !== curKey) return true;
      if (t.checked) state.acctSelected.add(t.dataset.tmSel);
      else state.acctSelected.delete(t.dataset.tmSel);
      render();
      return true;
    }
    if (t.id === 'tm-imp-file' && t.files?.[0]) {
      const file = t.files[0];
      const reader = new FileReader();
      reader.onload = () => {
        state.importText = String(reader.result || '');
        state.importPreview = null;
        render();
      };
      reader.readAsText(file, 'utf8');
      t.value = '';
      return true;
    }
    return false;
  }

  let searchTimer = null;
  function handleInput(event, { render }) {
    const t = event.target;
    if (t.id === 'tm-ac-search') {
      state.acctSearch = t.value;
      state.acctPage = 1;
      state.acctSelected.clear();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => render(), 240);
      return true;
    }
    if (t.id === 'tm-imp-text') {
      state.importText = t.value;
      return true;
    }
    return false;
  }

  if (typeof addEventListener === 'function') {
    addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (state.obsGuideOpen) {
        state.obsGuideOpen = false;
        const mask = document.getElementById('obs-guide-mask');
        if (mask) mask.remove();
        return;
      }
      if (!state.drawer.open) return;
      if (document.getElementById?.('rem-modal')) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'SELECT') return;
      closeDrawer();
    });
  }

  window.TeamUI = {
    invalidate,
    cancelPending,
    hasUnsavedForm,
    hasPendingProbe,
    renderOverview,
    renderWeekly,
    renderRankings,
    renderAccounts,
    renderSystemSection,
    openMemberDrawer,
    openAccountDrawer,
    closeDrawer,
    isDrawerOpen,
    handleClick,
    handleChange,
    handleInput,
  };
})();
