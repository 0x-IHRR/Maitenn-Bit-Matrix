// 页面框架沿用麦田的 render / load。四个视图，只读展示与名单管理。
let S = null;
let after = () => {};
let reportKind = 'day';
let matrixRange = '7d';
let slotScope = 'all';
let slotLang = 'all';
let slotMode = '24h';
let slotRange = '30d';
let benchOpen = false;
let probePollTimer = null;
let showHandle = (() => {
  try { return localStorage.getItem('xm_show_handle') === '1'; }
  catch { return false; }
})();
const tile = (lab, val, sub = '', cls = '') => `<div class="panel tile ${cls}"><div class="lab">${lab}</div><div class="val">${val}</div>${sub ? `<div class="dl">${sub}</div>` : ''}</div>`;
const sec = (title, note = '') => `<div class="sec"><h2>${title}</h2><span class="note">${note}</span></div>`;

function nameOf(handle, fallback = '') {
  if (fallback) return fallback;
  const hit = (S?.watchlist || []).find(item => item.handle === handle) || (S?.matrix || []).find(item => item.identity === handle);
  return hit?.display_name || hit?.displayName || `@${handle}`;
}
function accountCell(handle, displayName = '') {
  const title = displayName || nameOf(handle);
  const sub = showHandle && title !== `@${handle}` ? `<div class="fine">@${esc(handle)}</div>` : '';
  return `<a href="#/posts/${encodeURIComponent(handle)}"><b>${esc(title)}</b></a>${sub}`;
}

function vMatrix() {
  after = () => {
    Editorial.drawMatrix(S, { range: matrixRange, showHandle, slotScope, slotLang, slotMode, slotRange, benchOpen });
    const fold = $('#bench-fold');
    if (fold) fold.addEventListener('toggle', () => { benchOpen = fold.open; });
  };
  return Editorial.matrix(S, { range: matrixRange, showHandle, slotScope, slotLang, slotMode, slotRange, benchOpen });
}
function kindLabel(kind) {
  return { original: '原创', quote: '引用', self_reply: '串推' }[kind] || kind || '未获取';
}
function renderMixPanel(acct, posts) {
  const sum = (key) => posts.reduce((acc, p) => acc + (Number(p[key]) || 0), 0);
  const replies = acct?.replies ?? sum('replies');
  const reposts = (acct?.reposts ?? sum('reposts')) + (acct?.quotes ?? sum('quotes'));
  const bookmarks = acct?.bookmarks ?? sum('bookmarks');
  const likes = acct?.likes ?? sum('likes');
  const total = replies + reposts + bookmarks + likes;
  if (total <= 0) return '';
  const items = [
    ['评论', replies, '#16a34a'],
    ['转发/引用', reposts, '#4f46e5'],
    ['收藏', bookmarks, '#0f766e'],
    ['点赞', likes, '#94a3b8'],
  ];
  const bar = items.map(([, val, color]) => val > 0 ? `<div style="width:${(val / total * 100).toFixed(1)}%;background:${color}"></div>` : '').join('');
  const leg = items.map(([lab, val, color]) => `<span><i style="background:${color}"></i>${lab} <b>${val.toLocaleString('zh-CN')}</b> (${Math.round(val / total * 100)}%)</span>`).join('');
  return `${sec('互动构成', acct?.deepShare == null ? '' : `深互动占比 ${acct.deepShare}%`)}
    <div class="panel"><div class="mix-bar">${bar}</div><div class="mix-leg">${leg}</div></div>`;
}
function vPosts(handle) {
  const all = S.posts || [];
  const posts = handle ? all.filter(post => post.handle === handle) : all;
  const view30 = S.matrixViews?.['30d']?.rows || S.matrix || [];
  const acct = handle ? view30.find(row => row.identity === handle) : null;
  const diag = handle ? (S.accountAnalytics?.[handle] || null) : null;
  const title = handle ? nameOf(handle, acct?.displayName || '') : '全部账号';
  const idBadge = handle && showHandle && title !== `@${handle}` ? ` · @${esc(handle)}` : '';
  const idToggle = `<label class="swrow" style="gap:6px;margin:0"><input class="switch" type="checkbox" id="toggle-handle-id" ${showHandle ? 'checked' : ''}><span>显示账号 ID</span></label>`;
  const metaBadges = acct ? `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px">${Editorial.groupPill(acct.group, acct.list)}${acct.anomalies?.length || acct.gap ? Editorial.anomalyChips(acct.anomalies, acct.gap) : ''}</div>` : '';

  const rateSub = [
    acct?.bookmarkPermille == null ? '' : `藏 ${esc(Number(acct.bookmarkPermille).toFixed(2))}‰`,
    acct?.deepShare == null ? '' : `深互 ${esc(acct.deepShare)}%`,
  ].filter(Boolean).join(' · ');
  const cards = handle && acct ? `<div class="grid g4">${tile('当前粉丝', metricText(acct.followers), '', 'accent-blue')}${tile('近 30 天发帖', metricText(acct.posts ?? posts.length), acct.hashtagRate == null ? '' : `#标签率 ${acct.hashtagRate}%`, 'accent-indigo')}${tile('近 30 天浏览', metricText(acct.impressions), '', 'accent-amber')}${tile('整体互动率', acct.engagementRate == null ? '未获取' : `${esc(acct.engagementRate)}%`, rateSub, 'accent-green')}</div>` : '';
  const charts = posts.length ? `<div class="grid2" style="margin-top:16px">
      <div>${sec('单帖浏览走势', '最近 20 条 · 含滚动中位基线')}<div class="panel"><div class="chartbox" id="c-post-bars"></div></div></div>
      <div>${sec('浏览量 × 互动率', '中位数四象限')}<div class="panel"><div class="chartbox" id="c-post-quad"></div></div></div>
    </div>` : '';
  const mixPanel = handle ? renderMixPanel(acct, posts) : '';
  const acctModeTabs = `<div class="slot-bar"><div class="ctabs">${[['24h', '24 小时红热力'], ['6s', '6 档时段']].map(([k, t]) => `<button class="ct ${slotMode === k ? 'on' : ''}" type="button" data-slot-mode="${k}">${t}</button>`).join('')}</div></div>`;
  const acctSlotBody = slotMode === '24h' && diag?.hours24 ? Editorial.renderHourlyHeatmap(diag.hours24) : Editorial.renderTimeSlotMatrix(diag?.timeSlots);
  const slotPanel = handle && (diag?.hours24 || diag?.timeSlots) ? `${sec('单号发帖时段热力图', '近 30 天 · 浏览中位数')}<div class="panel">${acctModeTabs}${acctSlotBody}</div>` : '';

  const body = posts.map(post => {
    const href = safeUrl(post.url);
    return `<tr>
      <td>${accountCell(post.handle, post.displayName)}</td>
      <td>${kindLabel(post.kind)}</td>
      <td>${href ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${esc((post.text || '').slice(0, 42)) || '–'}</a>` : (esc((post.text || '').slice(0, 42)) || '–')}</td>
      <td>${viralChips(post.viral)}</td>
      <td class="n">${metricCell(post.impressions, post.dataTime ? when(post.dataTime) : '')}</td>
      <td class="n">${post.engagementRate == null ? '<span style="color:var(--t3)">未获取</span>' : `${esc(post.engagementRate)}%`}</td>
      <td class="n">${metricCell(post.likes)}</td>
      <td class="n">${metricCell(post.reposts)}</td>
      <td class="n">${metricCell(post.replies)}</td>
      <td class="n">${metricCell(post.quotes)}</td>
      <td class="n">${metricCell(post.bookmarks)}</td>
      <td>${post.createdAt ? when(post.createdAt) : (post.dataTime ? when(post.dataTime) : '未获取')}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="12"><div class="empty" style="height:24vh">还没有帖子。</div></td></tr>';

  after = () => { if (posts.length && Editorial.drawPostCharts) Editorial.drawPostCharts(posts, diag?.baselines || {}); };
  return `<div class="h1">${esc(title)}${idBadge}</div>
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:10px"><a href="#/matrix">← 返回矩阵</a>${idToggle}</div>
    ${metaBadges}
    ${cards}
    ${charts}
    ${mixPanel}
    ${slotPanel}
    ${sec('帖子明细', `${posts.length} 条`)}
    <div class="panel"><div class="tw"><table><thead><tr><th>账号</th><th>类型</th><th>正文</th><th>爆款</th><th class="n">浏览</th><th class="n">互动率</th><th class="n">赞</th><th class="n">转</th><th class="n">评</th><th class="n">引用</th><th class="n">收藏</th><th>发布时间</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}
function reportName(kind) {
  return { day: '日报', week: '周报', month: '月报' }[kind] || '日报';
}
function growthText(value) {
  if (value === '无快照') return '无快照';
  if (value == null) return '未获取';
  return (value > 0 ? '+' : '') + Number(value).toLocaleString('zh-CN');
}
function compareText(report) {
  const item = (label, value) => `${label} ${value == null ? '未获取' : (value > 0 ? '+' : '') + Number(value).toLocaleString('zh-CN')}`;
  return `较上一${report.kind === 'month' ? '月' : report.kind === 'week' ? '周' : '日'} ${item('发帖', report.compare?.posts)} · ${item('浏览', report.compare?.impressions)} · ${item('涨粉', report.compare?.growth)}`;
}
function vTraffic() {
  const report = S.reports?.[reportKind];
  const tabs = `<div class="ctabs"><button class="ct ${reportKind === 'day' ? 'on' : ''}" type="button" data-report="day">日</button><button class="ct ${reportKind === 'week' ? 'on' : ''}" type="button" data-report="week">周</button><button class="ct ${reportKind === 'month' ? 'on' : ''}" type="button" data-report="month">月</button></div>`;
  const button = `<div class="btns"><button class="btn pri" id="report-build" type="button">生成</button></div>`;
  if (!report) {
    return `<div class="h1">流量</div>
      ${sec('复盘', '日 / 周 / 月')}
      <div class="panel">${tabs}${button}<div class="site-off empty" style="height:24vh">还没有复盘。</div></div>`;
  }
  const rows = report.rows || [];
  const idToggle = `<label class="swrow" style="gap:6px;margin:0"><input class="switch" type="checkbox" id="toggle-handle-id" ${showHandle ? 'checked' : ''}><span>显示账号 ID</span></label>`;
  const body = rows.map(row => {
    const topHref = safeUrl(row.top?.url);
    return `<tr>
      <td>${accountCell(row.handle, row.displayName)}</td>
      <td>${Editorial.groupPill(row.group)}</td>
      <td class="n">${metricCell(row.followers)}</td>
      <td class="n">${growthText(row.growth)}</td>
      <td class="n">${row.posts.original} / ${row.posts.quote} / ${row.posts.self_reply}</td>
      <td class="n">${metricCell(row.impressions)}</td>
      <td class="n">${row.engagementRate == null ? '<span style="color:var(--t3)">未获取</span>' : `${esc(row.engagementRate)}%`}</td>
      <td>${topHref ? `<a href="${topHref}" target="_blank" rel="noopener noreferrer">${topHref}</a><div class="fine">浏览 ${metricText(row.top.impressions)} · 赞 ${metricText(row.top.likes)} · 转 ${metricText(row.top.reposts)} · 评 ${metricText(row.top.replies)} · 藏 ${metricText(row.top.bookmarks)}</div>` : '<span style="color:var(--t3)">未获取</span>'}</td>
      <td>${viralChips({ absolute: row.viralAbsolute, relative: row.viralRelative })}</td>
      ${report.kind === 'day' ? '' : `<td class="n">${row.median == null ? '<span style="color:var(--t3)">未获取</span>' : esc(Number(row.median).toLocaleString('zh-CN'))}</td>`}
    </tr>`;
  }).join('') || '<tr><td colspan="9"><div class="empty" style="height:16vh">这个周期没有在观察的号。</div></td></tr>';
  const medianHead = report.kind === 'day' ? '' : '<th class="n">浏览中位数</th>';
  const medianNote = report.kind !== 'day' && report.median != null ? `<p class="fine">每帖浏览中位数 ${Number(report.median).toLocaleString('zh-CN')}。</p>` : '';
  return `<div class="h1">${reportName(report.kind)}</div><p class="lead">${esc(report.label)}</p>
    <div class="grid g4">${tile('在线 / 失效', `${fmt(report.accountsOnline)} / ${fmt(report.accountsDead)}`, '', 'accent-blue')}${tile('发帖', fmt(report.posts), `原创 ${fmt(report.kinds.original)} · 引用 ${fmt(report.kinds.quote)} · 串推 ${fmt(report.kinds.self_reply)}`, 'accent-indigo')}${tile('浏览', metricText(report.impressions), compareText(report), 'accent-amber')}${tile('涨粉', growthText(report.growth), `粉丝 ${metricText(report.followers)}`, 'accent-green')}</div>
    ${sec(reportName(report.kind), viralChips({ absolute: report.viralAbsolute, relative: report.viralRelative }))}
    <div class="panel"><div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:10px">${tabs}${idToggle}</div>${button}
      <div class="tw"><table><thead><tr><th>账号</th><th>分组</th><th class="n">粉丝</th><th class="n">涨粉</th><th class="n">原创/引用/串推</th><th class="n">浏览</th><th class="n">互动率</th><th>最高曝光帖</th><th>爆款</th>${medianHead}</tr></thead><tbody>${body}</tbody></table></div>
      ${medianNote}
    </div>`;
}
function watchChip(row) {
  if (row.status === 'checking') {
    return `<span class="st-chip scheduled"><span class="spin-dot"></span>检测中…</span>`;
  }
  const table = {
    ok: ['published', '✓', '正常', 'ok'],
    pending: ['idle', '?', '待核验', 'idle'],
    renamed: ['scheduled', '↻', '已改名', 'idle'],
    not_found: ['failed', '✕', '查无此号', 'bad'],
    suspended: ['failed', '✕', '已封禁', 'bad'],
    dead: ['failed', '!', '已失效', 'bad'],
    error: ['failed', '!', '检测异常', 'bad'],
    protected: ['awaiting_user', '!', '仅粉丝', 'warn'],
    invalid_handle: ['failed', '!', '格式不对', 'bad'],
    posts_error: ['awaiting_user', '!', '帖子未更新', 'warn'],
    removed: ['off', '–', '已移出', 'idle'],
  };
  const [cls, mark, label, tipLevel] = table[row.status] || ['idle', '?', row.status || '待核验', 'idle'];
  const needTip = !['ok', 'removed'].includes(row.status);
  if (needTip) {
    const lines = [row.detail || (row.status === 'pending' ? '尚未完成首次检测，可点击右侧「检测」立即核验' : `当前状态：${label}`)];
    return `<span class="st-chip ${cls} anom-chip" tabindex="0" data-tip-title="${esc(label)}" data-tip-level="${tipLevel}" data-tip-lines="${esc(JSON.stringify(lines))}"><i>${mark}</i>${label}</span>`;
  }
  return `<span class="st-chip ${cls}"><i>${mark}</i>${label}</span>`;
}
function vWatchlist() {
  const rows = S.watchlist || [];
  const active = rows.filter(row => row.enabled && row.status !== 'removed').length;
  const body = rows.map(row => {
    const canRetry = row.status !== 'removed' && row.status !== 'checking' && row.status !== 'ok';
    const actions = row.status === 'removed' ? '' : `<div class="btns" style="justify-content:flex-end;gap:6px">${canRetry ? `<button class="btn" type="button" data-probe="${esc(row.handle)}">${row.status === 'pending' ? '检测' : '重试'}</button>` : ''}<button class="btn" type="button" data-remove="${esc(row.handle)}">移出</button></div>`;
    return `<tr>
      <td><b>${esc(row.display_name || `@${row.handle}`)}</b><div class="fine">@${esc(row.handle)}</div></td>
      <td>${row.list === 'benchmark' ? '<span class="grp-pill grp-bench">对标</span>' : '<span class="grp-pill grp-drama">矩阵</span>'}</td>
      <td>${Editorial.groupPill(row.group, row.list)}</td>
      <td>${esc(row.display_name) || '–'}</td>
      <td><label class="swrow"><input class="switch" type="checkbox" data-enable="${esc(row.handle)}" ${row.enabled ? 'checked' : ''} ${row.status === 'removed' ? 'disabled' : ''}><span>${row.enabled ? '启用' : '停用'}</span></label></td>
      <td>${esc(row.note) || '–'}</td>
      <td>${watchChip(row)}</td>
      <td>${actions}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="8"><div class="site-off empty" style="height:24vh">还没有观察账号。</div></td></tr>';
  return `<div class="h1">名单</div>
    ${sec('观察名单', `${active} 个在用`)}
    <div class="panel"><div class="tw"><table><thead><tr><th>账号</th><th>名单</th><th>分组</th><th>名称</th><th>启用</th><th>备注</th><th>状态</th><th></th></tr></thead><tbody>${body}</tbody></table></div></div>
    ${sec('添加', '添加后自动后台检测状态')}
    <div class="panel">
      <div class="grid2">
        <div><label class="lab" for="wl-handle">账号</label><input class="inp" id="wl-handle" placeholder="输入 X 用户名"></div>
        <div><label class="lab" for="wl-list">名单</label><select class="inp" id="wl-list"><option value="matrix">自有矩阵</option><option value="benchmark">参考对标</option></select></div>
        <div><label class="lab" for="wl-group">分组</label><input class="inp" id="wl-group" placeholder="如：短剧 / 真人 / 对标参考"></div>
        <div><label class="lab" for="wl-name">名称</label><input class="inp" id="wl-name" placeholder="中文备注名（留空将自动回填）"></div>
        <div><label class="lab" for="wl-note">备注</label><input class="inp" id="wl-note" placeholder="人设或用途说明"></div>
      </div>
      <div class="btns"><button class="btn pri" type="button" id="wl-add">添加</button></div>
    </div>`;
}
async function postWatch(payload) {
  const response = await fetch('/api/watchlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || '没成功');
  return body;
}
function runLabel(status) {
  if (status === 'ok') return ['published', '完成'];
  if (status === 'partial') return ['awaiting_user', '部分完成'];
  if (status === 'failed') return ['failed', '失败'];
  return ['idle', '未获取'];
}
function deadLabel(status) {
  return { dead: '已失效', suspended: '已封禁', not_found: '查无此号' }[status] || '未获取';
}
function vSystem() {
  const quota = S.quota || {};
  const runs = S.runs || [];
  const dead = S.dead || [];
  const conflicts = S.conflicts || [];
  const runRows = runs.map(run => {
    const [cls, label] = runLabel(run.status);
    const time = run.started_at ? when(run.started_at) : '';
    return `<div class="prow pl-row"><span class="st-chip ${cls}"><i>${label.slice(0, 1)}</i>${label}</span>${time ? `<span>${time}</span>` : ''}</div>`;
  }).join('') || '<div class="empty" style="height:12vh">还没有运行记录</div>';
  const deadRows = dead.map(account => `<div class="prow pl-row"><span class="st-chip failed"><i>!</i>${esc(deadLabel(account.status))}</span><span>${esc(nameOf(account.handle))} (@${esc(account.handle)})${account.detail ? ` · ${esc(account.detail)}` : ''}</span></div>`).join('') || '<div class="empty" style="height:8vh">没有失效账号</div>';
  const conflictRows = conflicts.length ? conflicts.map(() => '<div class="prow pl-row"><span class="st-chip awaiting_user"><i>!</i>冲突</span></div>').join('') : '<div class="fine">没有冲突副本</div>';
  return `<div class="h1">系统</div>
    ${healthNotices(S.health || {})}
    <div class="grid g4">${tile('今日已用', quota.dayUsed == null ? '未获取' : fmt(quota.dayUsed), '', 'accent-blue')}${tile('今日剩余', metricText(quota.dayLeft), '', 'accent-green')}${tile('本分钟剩余', metricText(quota.minuteLeft), `上限 ${fmt(quota.minuteCap)}`, 'accent-indigo')}${tile('失效账号', fmt(dead.length), '', 'accent-amber')}</div>
    ${sec('最近运行', `${runs.length} 条`)}
    <div class="panel">${runRows}</div>
    ${sec('失效账号', `${dead.length} 个`)}
    <div class="panel">${deadRows}</div>
    ${sec('冲突副本', conflicts.length ? `${conflicts.length} 份` : '没有')}
    <div class="panel">${conflictRows}</div>`;
}

function render() {
  const hash = location.hash || '#/matrix';
  const parts = hash.slice(2).split('/');
  const key = parts[0] || 'matrix';
  const views = { matrix: vMatrix, traffic: vTraffic, watchlist: vWatchlist, system: vSystem, posts: () => vPosts(parts[1] ? decodeURIComponent(parts[1]) : '') };
  const view = views[key] || vMatrix;
  after = () => {};
  $('#app').innerHTML = topbar(S, key === 'posts' ? 'matrix' : (views[key] ? key : 'matrix')) + view();
  after();
}
function syncProbePoll() {
  const hasChecking = (S?.watchlist || []).some(item => item.status === 'checking');
  if (hasChecking && !probePollTimer) {
    probePollTimer = setInterval(() => {
      if (document.hidden) return;
      const ae = document.activeElement;
      if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && ae.id?.startsWith('wl-')) return;
      load();
    }, 2000);
  } else if (!hasChecking && probePollTimer) {
    clearInterval(probePollTimer);
    probePollTimer = null;
  }
}
async function load() {
  try {
    S = await api('/api/status');
    render();
    syncProbePoll();
  } catch (error) {
    if (!S) $('#app').innerHTML = `<div class="empty" style="height:60vh">连不上本服务（${esc(error.message)}）</div>`;
  }
}
document.addEventListener('click', async (event) => {
  const rangeTab = event.target.closest('[data-matrix-range]');
  if (rangeTab) {
    matrixRange = rangeTab.dataset.matrixRange;
    render();
    return;
  }
  const slotRangeTab = event.target.closest('[data-slot-range]');
  if (slotRangeTab) {
    slotRange = slotRangeTab.dataset.slotRange;
    render();
    return;
  }
  const scopeTab = event.target.closest('[data-slot-scope]');
  if (scopeTab) {
    slotScope = scopeTab.dataset.slotScope;
    render();
    return;
  }
  const langTab = event.target.closest('[data-slot-lang]');
  if (langTab) {
    slotLang = langTab.dataset.slotLang;
    render();
    return;
  }
  const modeTab = event.target.closest('[data-slot-mode]');
  if (modeTab) {
    slotMode = modeTab.dataset.slotMode;
    render();
    return;
  }
  const reportTab = event.target.closest('[data-report]');
  if (reportTab) {
    reportKind = reportTab.dataset.report;
    render();
    return;
  }
  if (event.target.id === 'report-build') {
    event.target.disabled = true;
    try {
      const body = await api('/api/reports?rebuild=1');
      S.reports = body.reports;
      render();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  const tab = event.target.closest('.ctabs .ct');
  if (tab?.parentElement) {
    for (const item of tab.parentElement.querySelectorAll('.ct')) item.classList.toggle('on', item === tab);
    return;
  }
  if (event.target.id === 'wl-add') {
    event.target.disabled = true;
    try {
      await postWatch({ action: 'add', handle: $('#wl-handle').value, list: $('#wl-list').value, group: $('#wl-group').value, display_name: $('#wl-name').value, note: $('#wl-note').value, probe: true });
      toast('已添加，正在后台检测状态');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  const probeBtn = event.target.closest('[data-probe]');
  if (probeBtn) {
    probeBtn.disabled = true;
    try {
      await postWatch({ action: 'probe', handle: probeBtn.dataset.probe });
      toast('正在重新检测');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (probeBtn.isConnected) probeBtn.disabled = false; }
    return;
  }
  const remove = event.target.closest('[data-remove]');
  if (remove) {
    if (!confirm(`把 @${remove.dataset.remove} 移出名单？`)) return;
    try { await postWatch({ action: 'remove', handle: remove.dataset.remove, confirm: true }); toast('已移出'); await load(); }
    catch (error) { toast(error.message); }
  }
});
document.addEventListener('change', async (event) => {
  const input = event.target;
  if (input.id === 'toggle-handle-id') {
    showHandle = input.checked;
    try { localStorage.setItem('xm_show_handle', showHandle ? '1' : '0'); } catch { /* 忽略隐私模式限制 */ }
    render();
    return;
  }
  if (!input.matches?.('[data-enable]')) return;
  input.disabled = true;
  try { await postWatch({ action: 'enable', handle: input.dataset.enable, enabled: input.checked }); await load(); }
  catch (error) { toast(error.message); input.checked = !input.checked; input.disabled = false; }
});
let anomPopEl = null;
let anomAnchorEl = null;
function hideAnomPop() {
  anomAnchorEl = null;
  if (anomPopEl) anomPopEl.classList.remove('show');
}
function showAnomPop(chipEl) {
  if (!chipEl) return;
  let lines = [];
  try { lines = JSON.parse(chipEl.dataset.tipLines || '[]'); } catch { lines = []; }
  if (!Array.isArray(lines) || !lines.length) return;
  if (!anomPopEl) {
    anomPopEl = document.createElement('div');
    anomPopEl.id = 'anom-pop';
    anomPopEl.setAttribute('role', 'tooltip');
    document.body.append(anomPopEl);
  }
  const title = chipEl.dataset.tipTitle || '';
  const badge = chipEl.dataset.tipBadge || '打标依据';
  const level = ['bad', 'warn', 'idle'].includes(chipEl.dataset.tipLevel) ? chipEl.dataset.tipLevel : 'warn';
  anomPopEl.className = level;
  anomPopEl.innerHTML = `<div class="ap-hd"><b>${esc(title)}</b><span>${esc(badge)}</span></div><ul>${lines.map(line => `<li>${esc(line)}</li>`).join('')}</ul>`;
  anomPopEl.style.left = '-9999px';
  anomPopEl.style.top = '-9999px';
  anomPopEl.classList.add('show');
  const rect = chipEl.getBoundingClientRect();
  const pop = anomPopEl.getBoundingClientRect();
  const margin = 12;
  let left = rect.left + rect.width / 2 - pop.width / 2;
  left = Math.max(margin, Math.min(window.innerWidth - pop.width - margin, left));
  let top = rect.top - pop.height - 8;
  if (top < margin) top = rect.bottom + 8;
  anomPopEl.style.left = `${Math.round(left)}px`;
  anomPopEl.style.top = `${Math.round(top)}px`;
  anomAnchorEl = chipEl;
}
document.addEventListener('pointerover', (event) => {
  const chipEl = event.target.closest?.('.anom-chip');
  if (chipEl) showAnomPop(chipEl);
});
document.addEventListener('pointerout', (event) => {
  if (!anomAnchorEl) return;
  const leaving = event.target.closest?.('.anom-chip');
  if (!leaving) return;
  if (event.relatedTarget && leaving.contains(event.relatedTarget)) return;
  hideAnomPop();
});
document.addEventListener('focusin', (event) => {
  const chipEl = event.target.closest?.('.anom-chip');
  if (chipEl) showAnomPop(chipEl);
});
document.addEventListener('focusout', (event) => {
  if (event.target.closest?.('.anom-chip')) hideAnomPop();
});
addEventListener('scroll', hideAnomPop, true);
addEventListener('hashchange', () => { hideAnomPop(); if (S) { render(); scrollTo(0, 0); } });
addEventListener('resize', () => { hideAnomPop(); after(); });
load();
setInterval(() => { if (!document.hidden && S) load(); }, 60000);
