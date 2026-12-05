// 页面框架沿用麦田的 render / load。四个视图，只读展示与名单管理。
let S = null;
let after = () => {};
let reportKind = 'day';
let screenRange = '7d';
let matrixRange = '7d';
let slotScope = 'all';
let slotLang = 'all';
let slotMode = '24h';
let slotMetric = 'lift';
let slotRange = '30d';
let quadScale = 'sqrt';
let fanMode = 'delta';
let fanHidden = new Set();
let benchOpen = false;
let removedOpen = false;
let calMonth = '';
let calSelectedDay = '';
let calCache = new Map();
let postCache = new Map();
let openFolds = new Set();
let envAutoChecked = false;
let modalDismissed = false;
let probePollTimer = null;
const clientErrors = [];
function pushClientError(kind, msg) {
  clientErrors.push(`[${new Date().toISOString()}] ${kind}: ${String(msg || '').slice(0, 260)}`);
  if (clientErrors.length > 20) clientErrors.shift();
}
addEventListener('error', (e) => pushClientError('error', e.message || e.error?.message || '未知脚本错误'));
addEventListener('unhandledrejection', (e) => pushClientError('rejection', e.reason?.message || e.reason || '未处理的异步异常'));
let showHandle = (() => {
  try { return localStorage.getItem('xm_show_handle') === '1'; }
  catch { return false; }
})();
let showNote = (() => {
  try { return localStorage.getItem('xm_show_note') === '1'; }
  catch { return false; }
})();
let showGrowth = (() => {
  try { return localStorage.getItem('xm_show_growth') === '1'; }
  catch { return false; }
})();
let workspaceMode = (() => {
  try { return localStorage.getItem('xm_workspace_mode') === 'team' ? 'team' : 'personal'; }
  catch { return 'personal'; }
})();
function setWorkspaceMode(mode, { navigate = true } = {}) {
  workspaceMode = mode === 'team' ? 'team' : 'personal';
  try { localStorage.setItem('xm_workspace_mode', workspaceMode); } catch { /* 忽略隐私模式限制 */ }
  window.TeamUI?.closeDrawer?.();
  if (workspaceMode === 'team') window.TeamUI?.invalidate();
  else window.TeamUI?.cancelPending?.();
  if (!navigate) return;
  const target = workspaceMode === 'team' ? '#/team/overview' : '#/screen';
  if (location.hash !== target) location.hash = target;
  else render();
}
const tile = (lab, val, sub = '', cls = '') => kpiCard({ label: lab, value: val, footer: sub, extraCls: cls });
const sec = (title, sub = '', right = '') => `<div class="sec"><div class="sec-l"><h2>${title}</h2>${sub ? `<span class="sec-sub">${sub}</span>` : ''}</div>${right ? `<div class="sec-r">${right}</div>` : ''}</div>`;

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

function vScreen() {
  after = () => Editorial.drawScreen(S, { range: screenRange });
  return Editorial.screen(S, { range: screenRange });
}
function vOps() {
  after = () => window.OpsUI?.bindAfter?.();
  return window.OpsUI ? OpsUI.renderPage(S, render) : '<div class="panel"><div class="empty" style="height:36vh">运营工作台模块未加载</div></div>';
}
function vMatrix() {
  const opts = { range: matrixRange, showHandle, showNote, showGrowth, slotScope, slotLang, slotMode, slotMetric, slotRange, fanMode: 'delta', fanHidden, benchOpen };
  after = () => {
    Editorial.drawMatrix(S, opts);
    const fold = $('#bench-fold');
    if (fold) fold.addEventListener('toggle', () => { benchOpen = fold.open; });
  };
  return Editorial.matrix(S, opts);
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
    ['评论', replies, 'var(--c7)'],
    ['转发/引用', reposts, 'var(--c1)'],
    ['收藏', bookmarks, 'var(--c2)'],
    ['点赞', likes, 'var(--c-muted)'],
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
  const idToggle = !handle ? `<label class="swrow" style="gap:6px;margin:0"><input class="switch" type="checkbox" id="toggle-handle-id" ${showHandle ? 'checked' : ''}><span>显示账号 ID</span></label>` : '';
  const headBadges = acct ? `${Editorial.groupPill(acct.group, acct.list)}${acct.anomalies?.length || acct.gap ? Editorial.anomalyChips(acct.anomalies, acct.gap) : ''}` : '';
  const headerHtml = handle
    ? `<div class="acct-top-nav"><a href="#/matrix">← 返回矩阵</a></div>
       <div class="acct-head"><div class="h1">${esc(title)}</div>${headBadges}</div>`
    : `<div class="h1">${esc(title)}</div>
       <div class="acct-top-nav"><a href="#/matrix">← 返回矩阵</a>${idToggle}</div>`;

  // 信息架构去重：深互动占比已由下方「互动构成」板块承接，此处仅展示互补的收藏‰
  const noPosts30 = (acct?.posts ?? posts.length) === 0;
  const rateSub = acct?.bookmarkPermille == null ? '' : `收藏 ${esc(Number(acct.bookmarkPermille).toFixed(2))}‰`;
  const impCardVal = acct?.impressions == null && noPosts30 ? '<span style="color:var(--t3);font-size:20px;font-weight:500">暂无发帖</span>' : metricText(acct?.impressions);
  const rateCardVal = acct?.engagementRate == null ? (noPosts30 ? '<span style="color:var(--t3)">–</span>' : '未获取') : `${esc(acct.engagementRate)}%`;
  const cards = handle && acct ? `<div class="grid g4">${kpiCard({ icon: 'users', label: '当前粉丝', value: metricText(acct.followers) })}${kpiCard({ icon: 'file-text', label: '近 30 天发帖', value: metricText(acct.posts ?? posts.length), footer: acct.hashtagRate == null ? '' : `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">#标签率</span><b class="sp-v num">${acct.hashtagRate}%</b></div></div>` })}${kpiCard({ icon: 'eye', iconTone: 'accent', label: '近 30 天浏览', value: impCardVal })}${kpiCard({ icon: 'activity', iconTone: 'success', label: '整体互动率', value: rateCardVal, footer: rateSub ? `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">千次收藏</span><b class="sp-v num">${esc(Number(acct.bookmarkPermille).toFixed(2))}‰</b></div></div>` : '' })}</div>` : '';
  const quadScaleCtrl = `<span class="sec-tools"><span class="seg-mini" role="group" aria-label="四象限横轴刻度"><button type="button" class="${quadScale === 'sqrt' ? 'on' : ''}" data-quad-scale="sqrt" title="开方展开，避免爆款把其他帖子挤在左侧">展开</button><button type="button" class="${quadScale === 'linear' ? 'on' : ''}" data-quad-scale="linear" title="按原始线性比例展示">线性</button></span></span>`;
  const charts = posts.length ? `<div class="grid2" style="margin-top:16px">
      <div>${sec('单帖浏览走势', '最近 20 条 · 含滚动中位基线')}<div class="panel"><div class="chartbox" id="c-post-bars"></div></div></div>
      <div>${sec('浏览量 × 互动率', '中位数四象限', quadScaleCtrl)}<div class="panel"><div class="chartbox" id="c-post-quad"></div></div></div>
    </div>` : '';
  const mixPanel = handle ? renderMixPanel(acct, posts) : '';
  const acctModeTabs = `<div class="slot-bar"><div class="ctabs">${[['24h', '24 小时'], ['6s', '6 档时段']].map(([k, t]) => `<button class="ct ${slotMode === k ? 'on' : ''}" type="button" data-slot-mode="${k}">${t}</button>`).join('')}</div></div>`;
  const acctSlotBody = slotMode === '24h' && diag?.hours24 ? Editorial.renderHourlyHeatmap(diag.hours24) : Editorial.renderTimeSlotMatrix(diag?.timeSlots);
  const slotNote = slotMode === '24h' ? '近 30 天 · 相对平时倍率（上海时间）' : '近 30 天 · 浏览中位数（上海时间）';
  const slotPanel = handle && (diag?.hours24 || diag?.timeSlots) ? `${sec('单号发帖时段热力图', slotNote)}<div class="panel">${acctModeTabs}${acctSlotBody}</div>` : '';

  const latestDataTime = posts.reduce((best, p) => {
    const ms = Date.parse(p.dataTime || '');
    if (!Number.isFinite(ms)) return best;
    return !best || ms > best.ms ? { ms, iso: p.dataTime } : best;
  }, null)?.iso || '';
  const colSpan = handle ? 11 : 12;
  const body = posts.map(post => {
    const href = safeUrl(post.url);
    return `<tr>
      ${handle ? '' : `<td>${accountCell(post.handle, post.displayName)}</td>`}
      <td>${kindLabel(post.kind)}</td>
      <td><a href="#/post/${encodeURIComponent(post.postId)}">${esc((post.text || '').slice(0, 48)) || '无正文'}</a>${href ? ` <a href="${href}" target="_blank" rel="noopener noreferrer" title="打开原帖" style="color:var(--t3);font-size:11.5px">↗</a>` : ''}</td>
      <td>${viralChips(post.viral)}</td>
      <td class="n">${metricCell(post.impressions)}</td>
      <td class="n">${post.engagementRate == null ? '<span style="color:var(--t3)">未获取</span>' : `${esc(post.engagementRate)}%`}</td>
      <td class="n">${metricCell(post.likes)}</td>
      <td class="n">${metricCell(post.reposts)}</td>
      <td class="n">${metricCell(post.replies)}</td>
      <td class="n">${metricCell(post.quotes)}</td>
      <td class="n">${metricCell(post.bookmarks)}</td>
      <td>${post.createdAt ? when(post.createdAt) : (post.dataTime ? when(post.dataTime) : '未获取')}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="${colSpan}"><div class="empty" style="height:24vh">还没有帖子。</div></td></tr>`;

  after = () => { if (posts.length && Editorial.drawPostCharts) Editorial.drawPostCharts(posts, diag?.baselines || {}, { quadScale }); };
  const tableNote = `${posts.length} 条${latestDataTime ? ` · 最近更新 ${when(latestDataTime)}` : ''}`;
  const opsCard = handle && window.OpsUI ? OpsUI.renderAccountCard(S, handle) : '';
  return `${headerHtml}
    ${cards}
    ${opsCard}
    ${charts}
    ${mixPanel}
    ${slotPanel}
    ${sec('帖子明细', tableNote)}
    <div class="panel"><div class="tw"><table><thead><tr>${handle ? '' : '<th>账号</th>'}<th>类型</th><th>正文</th><th>爆款</th><th class="n">浏览</th><th class="n">互动率</th><th class="n">赞</th><th class="n">转</th><th class="n">评</th><th class="n">引用</th><th class="n">收藏</th><th>发布时间</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}
function reportName(kind) {
  return { day: '日报', week: '周报', month: '月报' }[kind] || '日报';
}
function growthCell(value) {
  if (value === '无快照' || value == null) {
    return `<span style="color:var(--t3);cursor:help" data-tip="周期首尾两天均有粉丝快照后，自动计算净涨粉">–</span>`;
  }
  const n = Number(value);
  const cls = n > 0 ? 'color:var(--good);font-weight:600' : (n < 0 ? 'color:var(--crit);font-weight:600' : 'color:var(--t2)');
  return `<span style="${cls}">${n > 0 ? '+' : ''}${n.toLocaleString('zh-CN')}</span>`;
}
function cleanTweetTitle(text = '') {
  return String(text || '').replace(/https?:\/\/t\.co\/\S+/gi, '').replace(/\s+/g, ' ').trim();
}
function comparePill(pct, deltaVal, prevUnit) {
  if (pct != null && Number.isFinite(pct)) {
    const cls = pct > 0 ? 'up' : (pct < 0 ? 'down' : 'flat');
    const arrow = pct > 0 ? '↑' : (pct < 0 ? '↓' : '→');
    const deltaTip = deltaVal == null ? '' : `变化量：${deltaVal > 0 ? '+' : ''}${Number(deltaVal).toLocaleString('zh-CN')}`;
    return `<span class="mom ${cls}"${deltaTip ? ` data-tip="${esc(deltaTip)}"` : ''}>较上${prevUnit} ${arrow} ${Math.abs(pct)}%</span>`;
  }
  if (deltaVal != null && Number.isFinite(deltaVal)) {
    const cls = deltaVal > 0 ? 'up' : (deltaVal < 0 ? 'down' : 'flat');
    return `<span class="mom ${cls}">较上${prevUnit} ${deltaVal > 0 ? '+' : ''}${Number(deltaVal).toLocaleString('zh-CN')}</span>`;
  }
  return '';
}
function buildReportMarkdown(report) {
  const title = `## X 矩阵${reportName(report.kind)}复盘（${report.label}）`;
  const unit = report.kind === 'month' ? '一月' : (report.kind === 'week' ? '一周' : '一日');
  const impPct = report.compare?.impressionsPct != null ? `（较上${unit} ${report.compare.impressionsPct > 0 ? '+' : ''}${report.compare.impressionsPct}%）` : '';
  const postPct = report.compare?.postsPct != null ? `（较上${unit} ${report.compare.postsPct > 0 ? '+' : ''}${report.compare.postsPct}%）` : '';
  const lines = [
    title,
    '',
    `- **矩阵概况**：活跃 ${report.accountsOnline ?? 0} 个 / 失效 ${report.accountsDead ?? 0} 个 · 总粉丝 ${metricText(report.followers)}`,
    `- **发帖总量**：${report.posts ?? 0} 帖${postPct}（原创 ${report.kinds?.original ?? 0} / 引用 ${report.kinds?.quote ?? 0} / 串推 ${report.kinds?.self_reply ?? 0}）`,
    `- **曝光总量**：${metricText(report.impressions)}${impPct}${typeof report.growth === 'number' ? ` · 净涨粉 ${report.growth > 0 ? '+' : ''}${report.growth.toLocaleString('zh-CN')}` : ''}`,
    '',
    '### 分账号表现',
    '| 账号 | 分组 | 发帖 | 浏览 | 互动率 | 最高曝光帖 |',
    '| --- | --- | ---: | ---: | ---: | --- |',
  ];
  const sorted = [...(report.rows || [])].sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
  for (const r of sorted) {
    const postCnt = (r.posts?.original || 0) + (r.posts?.quote || 0) + (r.posts?.self_reply || 0);
    const topStr = r.top
      ? `${(cleanTweetTitle(r.top.text) || '查看原帖').slice(0, 26)}（${Number(r.top.impressions || 0).toLocaleString('zh-CN')}）`
      : '–';
    lines.push(`| ${r.displayName || `@${r.handle}`} | ${r.group || '–'} | ${postCnt} | ${metricText(r.impressions)} | ${r.engagementRate == null ? '–' : `${r.engagementRate}%`} | ${topStr.replace(/\|/g, '｜')} |`);
  }
  return lines.join('\n');
}
function vTraffic() {
  const report = S.reports?.[reportKind];
  const tabs = `<div class="ctabs" style="margin:0"><button class="ct ${reportKind === 'day' ? 'on' : ''}" type="button" data-report="day">日报</button><button class="ct ${reportKind === 'week' ? 'on' : ''}" type="button" data-report="week">周报</button><button class="ct ${reportKind === 'month' ? 'on' : ''}" type="button" data-report="month">月报</button></div>`;
  const button = `<button class="btn pri" id="report-build" type="button" title="按当前数据库最新采集快照立即重算日/周/月报">重新统计</button>`;
  if (!report) {
    return `${sec('周期复盘', '日 / 周 / 月 · 仅矩阵账号')}
      <div class="panel"><div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">${tabs}${button}</div><div class="site-off empty" style="height:24vh">还没有复盘记录，点右上角「重新统计」生成。</div></div>`;
  }
  const rows = [...(report.rows || [])].sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
  const idToggle = `<label class="swrow sm" style="gap:6px;margin:0"><input class="switch sm" type="checkbox" id="toggle-handle-id" ${showHandle ? 'checked' : ''}><span>显示账号 ID</span></label>`;
  const copyBtn = `<button class="btn sm" id="report-copy-md" type="button" title="复制为 Markdown 复盘摘要，可直接用于汇报或发给 AI">${ico('copy', { size: 13 })}<span>复制复盘</span></button>`;
  const prevUnit = report.kind === 'month' ? '一月' : (report.kind === 'week' ? '一周' : '一日');
  const postExtra = [
    report.kinds?.quote ? `<div class="sp-item"><span class="sp-k">引用</span><b class="sp-v num">${fmt(report.kinds.quote)}</b></div>` : '',
    report.kinds?.self_reply ? `<div class="sp-item"><span class="sp-k">串推</span><b class="sp-v num">${fmt(report.kinds.self_reply)}</b></div>` : '',
  ].filter(Boolean).join('');
  const postFooter = `<div class="stat-pairs">${postExtra || `<div class="sp-item"><span class="sp-k">构成</span><b class="sp-v">全部原创</b></div>`}</div>`;
  const impDeltaNum = report.compare?.impressions;
  const impFooter = impDeltaNum != null
    ? `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">较上${prevUnit}</span><b class="sp-v num ${impDeltaNum > 0 ? 'c-success' : (impDeltaNum < 0 ? 'c-danger' : '')}">${impDeltaNum > 0 ? '+' : ''}${Number(impDeltaNum).toLocaleString('en-US')}</b></div></div>`
    : '';

  const avgViews = report.impressions != null && report.posts > 0 ? Math.round(report.impressions / report.posts) : null;
  const hasGrowth = typeof report.growth === 'number' && Number.isFinite(report.growth);
  const bmPair = report.bookmarkPermille != null ? `<div class="sp-item"><span class="sp-k">千次收藏</span><b class="sp-v num">${esc(Number(report.bookmarkPermille).toFixed(2))}‰</b></div>` : '';
  const fourthCard = hasGrowth
    ? kpiCard({
      icon: 'trending-up',
      iconTone: 'success',
      label: '净涨粉',
      value: `${report.growth > 0 ? '+' : ''}${Number(report.growth).toLocaleString('en-US')}`,
      countKey: `rep-growth-${reportKind}`,
      countVal: report.growth,
      countPrefix: '+',
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">总粉丝</span><b class="sp-v num">${metricText(report.followers)}</b></div>${bmPair}</div>`,
    })
    : kpiCard({
      icon: 'activity',
      iconTone: 'success',
      label: '单帖均播',
      value: avgViews == null ? '—' : Number(avgViews).toLocaleString('en-US'),
      footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">总粉丝</span><b class="sp-v num">${metricText(report.followers)}</b></div>${bmPair}</div>`,
    });

  const rowMomPill = (cmp) => {
    if (!cmp) return '';
    if (cmp.impressionsPct != null && Number.isFinite(cmp.impressionsPct)) {
      const cls = cmp.impressionsPct > 0 ? 'up' : (cmp.impressionsPct < 0 ? 'down' : 'flat');
      const arrow = cmp.impressionsPct > 0 ? '↑' : (cmp.impressionsPct < 0 ? '↓' : '→');
      const tip = `上${prevUnit}浏览：${Number(cmp.prevImpressions || 0).toLocaleString('zh-CN')}\n变化量：${cmp.impressions > 0 ? '+' : ''}${Number(cmp.impressions || 0).toLocaleString('zh-CN')}`;
      return `<span class="mom ${cls}" data-tip="${esc(tip)}">${arrow} ${Math.abs(cmp.impressionsPct)}%</span>`;
    }
    if (cmp.prevImpressions === 0 && (cmp.impressions || 0) > 0) {
      return `<span class="mom flat" data-tip="上${prevUnit}无曝光，本周期新起量">新起量</span>`;
    }
    return '';
  };

  const body = rows.map(row => {
    const topHref = safeUrl(row.top?.url);
    const totalPosts = (row.posts?.original || 0) + (row.posts?.quote || 0) + (row.posts?.self_reply || 0);
    const subParts = [];
    if (row.posts?.quote) subParts.push(`引 ${row.posts.quote}`);
    if (row.posts?.self_reply) subParts.push(`串 ${row.posts.self_reply}`);
    const postCell = `<b>${totalPosts}</b>${subParts.length ? `<div class="fine" style="margin-top:2px">${subParts.join(' · ')}</div>` : ''}`;

    let topCell = '<span style="color:var(--t3)">–</span>';
    if (row.top) {
      const cleaned = cleanTweetTitle(row.top.text);
      const summary = cleaned ? cleaned.slice(0, 40) : '查看原帖';
      const detailHref = row.top.postId ? `#/post/${encodeURIComponent(row.top.postId)}` : topHref;
      const meta = [
        `浏览 ${metricText(row.top.impressions)}`,
        `赞 ${metricText(row.top.likes)}`,
        `转 ${metricText(row.top.reposts)}`,
        `评 ${metricText(row.top.replies)}`,
        `藏 ${metricText(row.top.bookmarks)}`,
      ].join(' · ');
      topCell = `<div class="rep-post">
        <div class="rep-post-hd">
          <a class="rep-txt" href="${detailHref}"${!row.top.postId && topHref ? ' target="_blank" rel="noopener noreferrer"' : ''} title="${esc(cleaned || row.top.url || '')}">${esc(summary)}</a>
          ${topHref ? `<a class="rep-ext" href="${topHref}" target="_blank" rel="noopener noreferrer" title="打开 X 原帖">↗</a>` : ''}
        </div>
        <div class="rep-post-meta">${meta}</div>
      </div>`;
    }
    const wl = (S.watchlist || []).find(w => w.handle === row.handle);
    const fanCell = row.followers == null && wl?.status === 'ok'
      ? `<span style="color:var(--t3);cursor:help" data-tip="周期截止前该号尚未纳入监控，暂无该日历史粉丝快照；下个周期自动显示">–</span>`
      : metricCell(row.followers);
    return `<tr>
      <td>${accountCell(row.handle, row.displayName)}</td>
      <td>${Editorial.groupPill(row.group)}</td>
      <td class="n">${fanCell}</td>
      <td class="n">${growthCell(row.growth)}</td>
      <td class="n">${postCell}</td>
      <td class="n col-imp"><span class="num-mom"><span class="num-v">${metricCell(row.impressions)}</span><span class="mom-slot">${rowMomPill(row.compare)}</span></span></td>
      <td class="n">${row.engagementRate == null ? '<span style="color:var(--t3)">–</span>' : `${esc(row.engagementRate)}%`}</td>
      <td>${topCell}</td>
      <td>${viralChips({ absolute: row.viralAbsolute, relative: row.viralRelative })}</td>
      ${report.kind === 'day' ? '' : `<td class="n">${row.median == null ? '<span style="color:var(--t3)">–</span>' : esc(Number(row.median).toLocaleString('zh-CN'))}</td>`}
    </tr>`;
  }).join('') || '<tr><td colspan="9"><div class="empty" style="height:16vh">这个周期没有在观察的号。</div></td></tr>';

  const medianHead = report.kind === 'day' ? '' : '<th class="n">浏览中位数</th>';
  const medianNote = report.kind !== 'day' && report.median != null ? `<p class="fine">每帖浏览中位数 ${Number(report.median).toLocaleString('zh-CN')}</p>` : '';
  const repCards = `<div class="grid g4">${kpiCard({
    icon: 'users',
    label: '活跃 / 失效',
    value: `${fmt(report.accountsOnline)} / ${fmt(report.accountsDead)}`,
    footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">矩阵账号</span><b class="sp-v num">${rows.length} 个</b></div></div>`,
  })}${kpiCard({
    icon: 'file-text',
    label: `${reportName(report.kind)}发帖`,
    right: comparePill(report.compare?.postsPct, report.compare?.posts, prevUnit),
    value: fmt(report.posts),
    countKey: `rep-post-${reportKind}`,
    countVal: report.posts,
    footer: postFooter,
  })}${kpiCard({
    icon: 'eye',
    iconTone: 'accent',
    label: `${reportName(report.kind)}浏览`,
    right: comparePill(report.compare?.impressionsPct, report.compare?.impressions, prevUnit),
    value: metricText(report.impressions),
    countKey: `rep-imp-${reportKind}`,
    countVal: report.impressions,
    footer: impFooter,
  })}${fourthCard}</div>`;
  return `<div class="bar-row">
      <div class="bar-l">${tabs}<span class="b-tag mono-num">${esc(report.label)}</span></div>
      <div class="bar-r">${idToggle}${copyBtn}${button}</div>
    </div>
    ${repCards}
    ${sec(`${reportName(report.kind)}明细`, viralChips({ absolute: report.viralAbsolute, relative: report.viralRelative }) || '按本周期浏览量降序')}
    <div class="panel">
      <div class="tw"><table><thead><tr><th>账号</th><th>分组</th><th class="n">粉丝</th><th class="n">涨粉</th><th class="n">发帖</th><th class="n col-imp"><span class="num-mom"><span class="num-v">浏览</span><span class="mom-slot"></span></span></th><th class="n">互动率</th><th>最高曝光帖</th><th>爆款</th>${medianHead}</tr></thead><tbody>${body}</tbody></table></div>
      ${medianNote}
    </div>`;
}
function watchChip(row) {
  if (row.status === 'checking') {
    return `<span class="st-chip scheduled"><span class="spin-dot"></span>检测中…</span>`;
  }
  const table = {
    ok: ['published', ico('check', { size: 11, stroke: 2.3 }), '正常', 'ok'],
    warming: ['scheduled', ico('sprout', { size: 11 }), '养号中', 'idle'],
    paused: ['idle', ico('pause', { size: 10 }), '暂搁', 'idle'],
    archived: ['off', ico('archive', { size: 10 }), '已归档', 'idle'],
    pending: ['idle', ico('circle-help', { size: 11 }), '待核验', 'idle'],
    renamed: ['scheduled', ico('refresh-cw', { size: 10 }), '已改名', 'idle'],
    not_found: ['failed', ico('x', { size: 11, stroke: 2.3 }), '查无此号', 'bad'],
    suspended: ['failed', ico('ban', { size: 11 }), '已封禁', 'bad'],
    dead: ['failed', ico('triangle-alert', { size: 11 }), '已失效', 'bad'],
    error: ['failed', ico('triangle-alert', { size: 11 }), '检测异常', 'bad'],
    protected: ['awaiting_user', ico('eye-off', { size: 11 }), '仅粉丝', 'warn'],
    invalid_handle: ['failed', ico('x', { size: 11, stroke: 2.3 }), '格式不对', 'bad'],
    posts_error: ['awaiting_user', ico('triangle-alert', { size: 11 }), '帖子未更新', 'warn'],
    removed: ['off', ico('minus', { size: 11 }), '已移出', 'idle'],
  };
  const [cls, mark, label, tipLevel] = table[row.status] || ['idle', ico('circle-help', { size: 11 }), row.status || '待核验', 'idle'];
  const needTip = !['ok', 'removed'].includes(row.status);
  if (needTip) {
    const lines = [row.detail || (row.status === 'pending' ? '尚未完成首次检测，可点击右侧「检测」立即核验' : (row.status === 'warming' ? '养号阶段，持续监控数据' : (row.status === 'archived' ? '已归档，保留历史数据，随时可恢复' : (row.status === 'paused' ? '已暂搁，保留历史数据，随时可恢复' : `当前状态：${label}`))))];
    return `<span class="st-chip ${cls} anom-chip" tabindex="0" data-tip-title="${esc(label)}" data-tip-level="${tipLevel}" data-tip-lines="${esc(JSON.stringify(lines))}"><i>${mark}</i>${esc(label)}</span>`;
  }
  return `<span class="st-chip ${cls}"><i>${mark}</i>${esc(label)}</span>`;
}
function vWatchlist() {
  const allRows = (S.watchlist || []).slice().sort((a, b) => {
    const la = a.list === 'benchmark' ? 1 : 0;
    const lb = b.list === 'benchmark' ? 1 : 0;
    if (la !== lb) return la - lb;
    const offA = a.status === 'paused' || a.status === 'archived' ? 1 : 0;
    const offB = b.status === 'paused' || b.status === 'archived' ? 1 : 0;
    if (offA !== offB) return offA - offB;
    return String(a.handle || '').localeCompare(String(b.handle || ''));
  });
  const rows = allRows.filter(row => row.status !== 'removed');
  const removedRows = allRows.filter(row => row.status === 'removed');
  const active = rows.filter(row => row.enabled).length;
  const pausedCount = rows.filter(row => row.status === 'paused' || row.status === 'archived').length;
  const sopTemplates = S.sopTemplates || [];
  const body = rows.map(row => {
    const isOff = row.status === 'paused' || row.status === 'archived';
    const curLife = row.status === 'warming' ? 'warming' : (row.status === 'paused' ? 'paused' : (row.status === 'archived' ? 'archived' : 'active'));
    const canRetry = row.status !== 'checking' && row.status !== 'ok' && row.status !== 'warming' && !isOff;
    const lifeSelect = `<select class="inp wl-life-sel" data-lifecycle="${esc(row.handle)}" aria-label="账号阶段">
      <option value="active" ${curLife === 'active' ? 'selected' : ''}>运营中</option>
      <option value="warming" ${curLife === 'warming' ? 'selected' : ''}>养号中</option>
      <option value="paused" ${curLife === 'paused' ? 'selected' : ''}>暂搁</option>
      <option value="archived" ${curLife === 'archived' ? 'selected' : ''}>已归档</option>
    </select>`;
    const sopSelect = row.list === 'matrix'
      ? `<select class="inp wl-life-sel" data-ops-sop="${esc(row.handle)}" aria-label="SOP策略" style="max-width:136px">
          <option value="" ${!row.sop_id ? 'selected' : ''}>自动默认</option>
          ${sopTemplates.map(t => `<option value="${esc(t.id)}" ${row.sop_id === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
        </select>`
      : '<span style="color:var(--t3)">–</span>';
    const typeSelect = `<select class="wl-type-sel ${row.list === 'benchmark' ? 'is-bench' : 'is-matrix'}" data-edit-list="${esc(row.handle)}" aria-label="切换账号类型" title="点击切换矩阵 / 对标">
      <option value="matrix" ${row.list !== 'benchmark' ? 'selected' : ''}>矩阵</option>
      <option value="benchmark" ${row.list === 'benchmark' ? 'selected' : ''}>对标</option>
    </select>`;
    const groupBtn = `<button class="wl-grp-btn" type="button" data-edit-group="${esc(row.handle)}" data-cur-group="${esc(row.group || '')}" data-cur-list="${esc(row.list || 'matrix')}" title="点击修改分组">${Editorial.groupPill(row.group, row.list)}</button>`;
    const nameBtn = `<button class="note-btn ${row.display_name ? '' : 'empty-note'}" type="button" data-edit-name="${esc(row.handle)}" data-cur-name="${esc(row.display_name || '')}" title="点击修改名称" style="max-width:100%">${row.display_name ? esc(row.display_name) : '+ 设置名称'}</button>`;
    const actions = `<div class="btns" style="justify-content:flex-end;gap:6px;margin-top:0">${canRetry ? `<button class="btn" type="button" data-probe="${esc(row.handle)}" style="padding:5px 12px;font-size:12.5px">${row.status === 'pending' ? '检测' : '重试'}</button>` : ''}<button class="btn" type="button" data-remove="${esc(row.handle)}" style="padding:5px 12px;font-size:12.5px">移出</button></div>`;
    const noteCell = `<button class="note-btn ${row.note ? '' : 'empty-note'}" type="button" data-edit-note="${esc(row.handle)}" data-cur-note="${esc(row.note || '')}" title="点击编辑备注" style="max-width:100%">${row.note ? esc(row.note) : '+ 添加备注'}</button>`;
    return `<tr>
      <td class="col-acct"><a href="#/posts/${encodeURIComponent(row.handle)}"><b>${esc(row.display_name || `@${row.handle}`)}</b></a><div class="fine">@${esc(row.handle)}</div></td>
      <td class="col-type">${typeSelect}</td>
      <td class="col-grp">${groupBtn}</td>
      <td class="col-name">${nameBtn}</td>
      <td class="col-sw"><label class="swrow"><input class="switch" type="checkbox" data-enable="${esc(row.handle)}" ${row.enabled ? 'checked' : ''}><span>${row.enabled ? (row.status === 'warming' ? '养号中' : '启用') : (row.status === 'archived' ? '已归档' : (row.status === 'paused' ? '已暂搁' : '停用'))}</span></label></td>
      <td class="col-note">${noteCell}</td>
      <td class="col-st">${watchChip(row)}</td>
      <td class="col-life">${lifeSelect}</td>
      <td class="col-life">${sopSelect}</td>
      <td class="col-act">${actions}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="10"><div class="site-off empty" style="height:24vh">还没有观察账号。</div></td></tr>';

  const removedBody = removedRows.map(row => `<tr>
      <td class="col-acct"><a href="#/posts/${encodeURIComponent(row.handle)}"><b>${esc(row.display_name || `@${row.handle}`)}</b></a><div class="fine">@${esc(row.handle)}</div></td>
      <td class="col-type">${row.list === 'benchmark' ? '<span class="grp-pill grp-bench">对标</span>' : '<span class="grp-pill grp-drama">矩阵</span>'}</td>
      <td class="col-grp">${Editorial.groupPill(row.group, row.list)}</td>
      <td class="col-note" style="color:var(--t2)">${esc(row.note) || '–'}</td>
      <td class="col-st">${watchChip(row)}</td>
      <td class="col-act"><button class="btn" type="button" data-restore-removed="${esc(row.handle)}" data-restore-list="${esc(row.list || 'matrix')}" data-restore-group="${esc(row.group || '')}" data-restore-name="${esc(row.display_name || '')}" data-restore-note="${esc(row.note || '')}" style="padding:5px 12px;font-size:12.5px">恢复监控</button></td>
    </tr>`).join('');
  const removedFold = removedRows.length
    ? `<details class="panel bench-fold" id="removed-fold" ${removedOpen ? 'open' : ''}>
        <summary>
          <div class="bench-fold-head">
            <h3>已移出账号</h3>
            <div class="bench-fold-stats">
              <span>${removedRows.length} 个</span>
              <span>已停止采集 · 保留历史数据，随时可恢复</span>
            </div>
          </div>
        </summary>
        <div class="bench-fold-body">
          <div class="tw"><table class="wl-tbl wl-tbl-removed"><thead><tr><th class="col-acct">账号</th><th class="col-type">类型</th><th class="col-grp">分组</th><th class="col-note">备注</th><th class="col-st">状态</th><th class="col-act">操作</th></tr></thead><tbody>${removedBody}</tbody></table></div>
        </div>
      </details>`
    : '';

  after = () => {
    const fold = $('#removed-fold');
    if (fold) fold.addEventListener('toggle', () => { removedOpen = fold.open; });
  };
  return `<div class="wl-top-bar"><span>点击类型、分组、名称或备注可直接修改</span><span class="wl-count">${active} 个监控</span></div>
    <div class="panel"><div class="tw"><table class="wl-tbl"><thead><tr><th class="col-acct">账号</th><th class="col-type">类型</th><th class="col-grp">分组</th><th class="col-name">名称</th><th class="col-sw">启用</th><th class="col-note">备注</th><th class="col-st">状态</th><th class="col-life">阶段</th><th class="col-life">SOP策略</th><th class="col-act">操作</th></tr></thead><tbody>${body}</tbody></table></div></div>
    ${removedFold}
    ${sec('添加账号', '添加后自动后台检测状态')}
    <div class="panel">
      <div class="grid2">
        <div><label class="lab" for="wl-handle">账号</label><input class="inp" id="wl-handle" placeholder="输入 X 用户名"></div>
        <div><label class="lab" for="wl-list">类型</label><select class="inp" id="wl-list"><option value="matrix">矩阵账号</option><option value="benchmark">对标账号</option></select></div>
        <div><label class="lab" for="wl-group">分组</label><input class="inp" id="wl-group" placeholder="如：短剧 / 真人 / 对标"></div>
        <div><label class="lab" for="wl-name">名称</label><input class="inp" id="wl-name" placeholder="中文备注名（留空将自动回填）"></div>
        <div><label class="lab" for="wl-note">备注</label><input class="inp" id="wl-note" placeholder="人设或用途说明"></div>
      </div>
      <div class="btns" style="justify-content:center;margin-top:18px"><button class="btn pri" type="button" id="wl-add" style="padding:8px 34px">添加</button></div>
    </div>`;
}
async function postJson(endpoint, payload) {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || '没成功');
  return body;
}
window.postJson = postJson;
function postWatch(payload) {
  return postJson('/api/watchlist', payload);
}
function shanghaiYmd(input = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(input));
  const pick = (t) => parts.find(i => i.type === t).value;
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}
function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function vCalendar() {
  const today = shanghaiYmd(new Date());
  const curMonth = today.slice(0, 7);
  if (!calMonth) calMonth = curMonth;
  const cached = calCache.get(calMonth);
  if (!cached) {
    const reqMonth = calMonth;
    after = () => {
      api(`/api/calendar?month=${encodeURIComponent(reqMonth)}`).then(body => {
        calCache.set(reqMonth, body.posts || []);
        if ((location.hash || '').startsWith('#/calendar') && calMonth === reqMonth) render();
      }).catch(err => {
        calCache.set(reqMonth, { error: err.message });
        if ((location.hash || '').startsWith('#/calendar') && calMonth === reqMonth) render();
      });
    };
  }
  const [year, month] = calMonth.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthStartYmd = `${calMonth}-01`;
  const monthEndYmd = `${calMonth}-${String(daysInMonth).padStart(2, '0')}`;
  const monthOpts = Array.from({ length: 12 }, (_, i) => {
    const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
    return `<option value="${ym}" ${ym === calMonth ? 'selected' : ''}>${year} 年 ${i + 1} 月</option>`;
  }).join('');
  const navBar = `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin:4px 0 12px">
    <div class="cal-nav">
      <button class="btn" type="button" id="cal-prev">‹ 上月</button>
      <select class="inp" id="cal-month-pick" aria-label="选择月份">${monthOpts}</select>
      <button class="btn" type="button" id="cal-next">下月 ›</button>
      ${calMonth !== curMonth ? '<button class="btn" type="button" id="cal-today">回到本月</button>' : ''}
    </div>
    <span class="fine" style="margin:0">仅统计矩阵账号 · 红点代表爆款帖 · 点击日期看当天推文</span>
  </div>`;

  if (!cached) {
    return `${navBar}<div class="panel"><div class="empty" style="height:36vh">正在加载 ${year} 年 ${month} 月发帖记录…</div></div>`;
  }
  if (cached.error) {
    return `${navBar}<div class="panel"><div class="empty" style="height:24vh">${esc(cached.error)}</div></div>`;
  }

  const byDay = new Map();
  for (const post of cached) {
    if (!post.createdAt) continue;
    const key = shanghaiYmd(post.createdAt);
    const arr = byDay.get(key) || [];
    arr.push(post);
    byDay.set(key, arr);
  }
  const startMs = Date.parse(`${monthStartYmd}T12:00:00+08:00`);
  const endMs = Date.parse(`${monthEndYmd}T12:00:00+08:00`);
  const startDow = (new Date(startMs).getUTCDay() + 6) % 7; // 周一=0
  const endDow = (new Date(endMs).getUTCDay() + 6) % 7;
  const gridStartMs = startMs - startDow * 864e5;
  const gridEndMs = endMs + (6 - endDow) * 864e5;

  if (!calSelectedDay || calSelectedDay < monthStartYmd || calSelectedDay > monthEndYmd) {
    if (calMonth === curMonth && byDay.has(today)) calSelectedDay = today;
    else calSelectedDay = [...byDay.keys()].sort().pop() || (calMonth === curMonth ? today : monthStartYmd);
  }

  const cells = [];
  for (let ms = gridStartMs; ms <= gridEndMs; ms += 864e5) {
    const ymd = shanghaiYmd(new Date(ms));
    const inMonth = ymd >= monthStartYmd && ymd <= monthEndYmd;
    const dayPosts = inMonth ? (byDay.get(ymd) || []) : [];
    const imp = dayPosts.reduce((s, p) => s + (p.impressions || 0), 0);
    const isToday = ymd === today;
    const isSel = ymd === calSelectedDay;
    const dots = dayPosts.slice(0, 6).map(p => `<i class="${p.viral?.absolute || p.viral?.relative ? 'viral' : ''}"></i>`).join('');
    cells.push(`<div class="cal-x-cell ${inMonth ? '' : 'out'} ${isSel ? 'on' : ''}" ${inMonth ? `data-cal-day="${ymd}"` : ''}>
      <div class="cal-x-day"><span>${inMonth ? Number(ymd.slice(8, 10)) : `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`}</span>${isToday ? '<span class="today-b">今天</span>' : ''}</div>
      ${dayPosts.length ? `<div class="cal-x-stat">${dayPosts.length} 帖</div><div class="cal-x-sub">曝光 ${esc(imp >= 10000 ? `${(imp / 10000).toFixed(1)}万` : imp.toLocaleString('zh-CN'))}</div><div class="cal-x-dots">${dots}</div>` : (inMonth ? '<div class="cal-x-sub" style="color:var(--t3);margin-top:4px">无发帖</div>' : '')}
    </div>`);
  }
  const activeDays = byDay.size;
  const monthPosts = cached.length;
  const monthImp = cached.reduce((s, p) => s + (p.impressions || 0), 0);
  const selPosts = (byDay.get(calSelectedDay) || []).sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
  const selRows = selPosts.map(post => {
    const href = safeUrl(post.url);
    return `<tr>
      <td>${accountCell(post.handle, post.displayName)}</td>
      <td>${kindLabel(post.kind)}</td>
      <td><a href="#/post/${encodeURIComponent(post.postId)}">${esc((post.text || '').slice(0, 48)) || '无正文'}</a>${href ? ` <a href="${href}" target="_blank" rel="noopener noreferrer" style="color:var(--t3);font-size:11.5px">↗</a>` : ''}</td>
      <td class="n">${metricCell(post.impressions)}</td>
      <td class="n">${post.engagementRate == null ? '<span style="color:var(--t3)">未获取</span>' : `${esc(post.engagementRate)}%`}</td>
      <td class="n">${metricCell(post.likes)}</td>
      <td class="n">${metricCell(post.replies)}</td>
      <td class="n">${metricCell(post.bookmarks)}</td>
      <td>${post.createdAt ? when(post.createdAt) : '未获取'}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="9"><div class="empty" style="height:12vh">这一天没有发帖记录</div></td></tr>';
  return `${navBar}
    ${sec(`${year} 年 ${month} 月发帖打卡`, `活跃 ${activeDays}/${daysInMonth} 天 · 累计 ${monthPosts} 帖 · 曝光 ${metricText(monthImp)}`)}
    <div class="panel" style="padding:0;overflow:hidden">
      <div class="cal-x-hd">${['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map(d => `<div>${d}</div>`).join('')}</div>
      <div class="cal-x-grid">${cells.join('')}</div>
    </div>
    ${sec(`${calSelectedDay} 发帖明细`, `${selPosts.length} 条 · 点击正文看单帖走势与完整文案`)}
    <div class="panel"><div class="tw"><table><thead><tr><th>账号</th><th>类型</th><th>正文</th><th class="n">浏览</th><th class="n">互动率</th><th class="n">赞</th><th class="n">评</th><th class="n">藏</th><th>时间</th></tr></thead><tbody>${selRows}</tbody></table></div></div>`;
}
function vPostDetail(postId) {
  const cached = postCache.get(postId);
  if (!cached) {
    after = () => {
      api(`/api/post?id=${encodeURIComponent(postId)}`).then(body => {
        postCache.set(postId, body.post);
        if (location.hash.startsWith(`#/post/${encodeURIComponent(postId)}`)) render();
      }).catch(err => {
        postCache.set(postId, { error: err.message });
        if (location.hash.startsWith(`#/post/${encodeURIComponent(postId)}`)) render();
      });
    };
    return `<div class="panel" style="margin-top:10px"><div class="empty" style="height:36vh">正在加载单帖走势…</div></div>`;
  }
  if (cached.error) {
    return `<div style="margin:8px 0 12px"><a href="#/matrix">← 返回矩阵</a></div><div class="panel"><div class="empty" style="height:24vh">${esc(cached.error)}</div></div>`;
  }
  const p = cached;
  const href = safeUrl(p.url);
  const ratioNote = p.peerMedian != null ? `同号中位 ${fmt(p.peerMedian)}${p.ratioToMedian != null ? `（${p.ratioToMedian}x）` : ''}` : '';
  const badges = [
    Editorial.groupPill(p.group, p.list),
    `<span class="b-tag">${kindLabel(p.kind)}</span>`,
    p.lang ? `<span class="b-tag">${p.lang === 'zh' ? '中文' : p.lang === 'en' ? '英文' : '其他语种'}</span>` : '',
    p.hasHashtag ? '<span class="b-tag win">含 #标签</span>' : '',
    p.hasExternalLink ? '<span class="b-tag ai">含外部链接</span>' : '',
    viralChips(p.viral),
  ].filter(Boolean).join('');
  const interactCard = `<div class="panel tile fx-card">
    <div class="kpi-top"><div class="kpi-id">${icoBox('activity', '', 14)}<span class="lab">赞 / 转 / 评 / 藏</span></div>${p.deepShare == null ? '' : `<span class="b-tag num">深互 ${p.deepShare}%</span>`}</div>
    <div class="mini-4">
      <span>赞<b class="num">${metricText(p.likes)}</b></span>
      <span>转<b class="num">${metricText(p.reposts)}</b></span>
      <span>评<b class="num">${metricText(p.replies)}</b></span>
      <span>藏<b class="num">${metricText(p.bookmarks)}</b></span>
    </div>
  </div>`;
  const cards = `<div class="grid g4">${kpiCard({ icon: 'eye', iconTone: 'accent', label: '当前浏览', value: metricText(p.impressions), footer: ratioNote ? `<div class="fine" style="margin:0">${esc(ratioNote)}</div>` : '' })}${kpiCard({ icon: 'trending-up', iconTone: 'success', label: '互动率', value: p.engagementRate == null ? '未获取' : `${esc(p.engagementRate)}%`, footer: p.bookmarkPermille == null ? '' : `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">千次收藏</span><b class="sp-v num">${Number(p.bookmarkPermille).toFixed(2)}‰</b></div></div>` })}${interactCard}${kpiCard({ icon: 'clock', label: '发布时间', value: p.createdAt ? when(p.createdAt) : '未获取', footer: `<div class="stat-pairs"><div class="sp-item"><span class="sp-k">已采样</span><b class="sp-v num">${p.snapshots?.length || 0} 次</b></div></div>` })}</div>`;
  const mixPanel = renderMixPanel(p, [p]);
  const snapRows = (p.snapshots || []).slice().reverse().map(s => `<tr>
    <td>${when(s.at)}</td>
    <td class="n">${metricCell(s.impressions)}</td>
    <td class="n">${metricCell(s.likes)}</td>
    <td class="n">${metricCell(s.reposts)}</td>
    <td class="n">${metricCell(s.replies)}</td>
    <td class="n">${metricCell(s.quotes)}</td>
    <td class="n">${metricCell(s.bookmarks)}</td>
  </tr>`).join('') || '<tr><td colspan="7"><div class="empty" style="height:10vh">暂无采样记录</div></td></tr>';
  after = () => Editorial.drawPostCurve(p.snapshots || [], p.peerMedian);
  return `<div class="h1-row"><div class="h1">${esc(p.displayName)}</div>${href ? `<a class="btn pri" href="${href}" target="_blank" rel="noopener noreferrer">去 X 查看原帖 ↗</a>` : ''}</div>
    <div style="margin-bottom:12px"><a href="#/posts/${encodeURIComponent(p.handle)}">← 返回 ${esc(p.displayName)}</a></div>
    <div class="panel" style="margin-bottom:14px">
      <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px">${badges}</div>
      <div class="post-fulltext">${esc(p.text || '（该帖无文本正文）')}</div>
    </div>
    ${cards}
    ${sec('浏览增长走势', '自动聚焦变化区间 · 悬停点位看详情')}
    <div class="panel"><div class="chartbox" id="c-post-curve"></div></div>
    ${mixPanel}
    ${sec('历史采样记录', `${p.snapshots?.length || 0} 次`)}
    <div class="panel"><div class="tw"><table><thead><tr><th>采样时间</th><th class="n">浏览</th><th class="n">赞</th><th class="n">转</th><th class="n">评</th><th class="n">引用</th><th class="n">收藏</th></tr></thead><tbody>${snapRows}</tbody></table></div></div>`;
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
const AGENT_INSTALL_PROMPT = `请在当前已解压的 X 矩阵数据监控项目目录内，帮我完成本机部署与配置（严格只读采集）：
1. 确认当前目录包含 server.mjs 和 package.json，并检查 Node 版本须 >= 22.13（项目零 npm 依赖，无需 npm install）。
2. 检查并安装只读采集工具 twitter-cli（优先 pipx install twitter-cli，其次 uv tool install twitter-cli）。
3. 运行 twitter status --json 检查 X 会话是否已登录；若未登录，引导我在本机 Chrome 打开 https://x.com/login 登录只读观察号后再复测。
4. 运行 npm run launchd:install 安装并启动 macOS 后台常驻监控服务（127.0.0.1:8791，关闭终端也能开机自启运行）及每日定时抓取任务。
5. 如需接入当前 AI 客户端作为 MCP 分析工具，将当前目录的 mcp.mjs 注册为本地 stdio MCP Server。
6. 完成后打开本机看板确认运行正常（全程不要在聊天中打印任何密钥明文）。`;

const AI_PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
};

function formatRunLists(raw) {
  if (!raw) return '';
  let arr = [];
  try {
    const parsed = JSON.parse(String(raw));
    arr = Array.isArray(parsed) ? parsed : [String(raw)];
  } catch {
    arr = String(raw).split(',').map(s => s.trim()).filter(Boolean);
  }
  const map = { matrix: '矩阵账号', benchmark: '参考对标', team: '团队账号' };
  return arr.map(k => map[k] || k).join(' + ');
}

function formatRunNote(note) {
  if (!note) return '';
  const text = String(note).trim();
  if (!text.startsWith('{')) return text;
  try {
    const obj = JSON.parse(text);
    const parts = [];
    const d = obj.dropped || {};
    if (d.retweet > 0) parts.push(`过滤 ${d.retweet} 条纯转发`);
    if (d.reply_to_others > 0) parts.push(`过滤 ${d.reply_to_others} 条回复他人`);
    if (d.reply_to_commenters > 0) parts.push(`过滤 ${d.reply_to_commenters} 条回复评论`);
    if (obj.pending > 0) parts.push(`待补抓 ${obj.pending} 条`);
    return parts.join(' · ');
  } catch {
    return text;
  }
}

function vSystem() {
  const quota = S.quota || {};
  const runs = S.runs || [];
  const dead = S.dead || [];
  const conflicts = S.conflicts || [];
  const kpi = S.kpi || { target: 0, cycleStartDay: 1, actual: 0 };
  const tg = S.telegram || { enabled: false, hasToken: false, chatId: '' };
  const ai = S.ai || { enabled: false, hasKey: false, baseUrl: '', model: '' };
  const autostart = S.autostart || { supported: false, enabled: false };
  const remItems = S.reminders?.items || [];
  const ops = S.ops || { running: false, task: '', lastResult: null, lastError: '', env: null };
  const env = ops.env;
  const foldAttr = (id) => `data-fold-id="${id}"${openFolds.has(id) ? ' open' : ''}`;

  const cliTileVal = !env ? '未检测' : (!env.installed ? '未安装' : (env.authenticated ? `@${env.username || '已登录'}` : '未登录'));
  const cliTileSub = !env ? '点击下方体检按钮核验' : (env.version || env.error || '');

  // Twitter CLI 环境体检与分步引导
  let envBody = '';
  let envSummaryTag = '<span class="b-tag">待检测</span>';
  if (!env) {
    envBody = `<div class="env-box"><div class="fine" style="margin:0">尚未执行本机 Twitter CLI 环境体检。点击上方「试运行 / 重新体检环境」可验证工具安装与 X 只读登录状态。</div></div>`;
  } else if (env.installed && env.authenticated) {
    envSummaryTag = `<span class="st-chip published"><i>${ico('check', { size: 11, stroke: 2.3 })}</i>@${esc(env.username || '已登录')}</span>`;
    envBody = `<div class="env-box">
      <div style="display:flex;align-items:center;flex-wrap:wrap;gap:10px">
        <span class="st-chip published"><i>${ico('check', { size: 11, stroke: 2.3 })}</i>环境就绪</span>
        <b>当前登录账号：@${esc(env.username || '未知')}</b>
        ${env.version ? `<span class="b-tag">${esc(env.version)}</span>` : ''}
        <span class="fine" style="margin:0">最近体检：${when(env.checkedAt)}</span>
      </div>
      <div class="fine" style="margin:0">路径：<code>${esc(env.bin)}</code> · 仅执行只读查询命令，绝不自动发帖或互动。</div>
    </div>`;
  } else if (!env.installed) {
    envSummaryTag = `<span class="st-chip failed"><i>${ico('x', { size: 11, stroke: 2.3 })}</i>未安装</span>`;
    envBody = `<div class="env-box">
      <div><span class="st-chip failed"><i>${ico('x', { size: 11, stroke: 2.3 })}</i>未检测到 Twitter CLI</span> <span class="fine" style="margin-left:8px">${esc(env.error)}</span></div>
      <div class="fine" style="margin:0">1. 在终端运行下面任意一条命令安装工具：</div>
      <div class="env-cmd"><span>pipx install twitter-cli</span><button type="button" data-copy="pipx install twitter-cli">复制</button></div>
      <div class="env-cmd"><span>uv tool install twitter-cli</span><button type="button" data-copy="uv tool install twitter-cli">复制</button></div>
      <div class="fine" style="margin:0">2. 安装完后在本机浏览器登录 X，再点击上方「试运行 / 重新体检环境」确认就绪。</div>
    </div>`;
  } else {
    envSummaryTag = '<span class="st-chip awaiting_user"><i>!</i>未登录</span>';
    envBody = `<div class="env-box">
      <div><span class="st-chip awaiting_user"><i>!</i>已安装但未登录</span> <span class="b-tag" style="margin-left:6px">${esc(env.version || '')}</span></div>
      <div class="fine" style="margin:0;color:var(--crit)">${esc(env.error)}</div>
      <div class="fine" style="margin:0">1. 在本机 Chrome 打开 X 登录你要用于只读采集的账号（建议使用非主力观察号）；<br>2. 登录完成后，点击上方「试运行 / 重新体检环境」验证会话是否已生效。</div>
      <div class="btns"><a class="btn pri" href="https://x.com/login" target="_blank" rel="noopener noreferrer">打开 X 登录页 ↗</a></div>
    </div>`;
  }

  const dayOptions = Array.from({ length: 28 }, (_, i) => i + 1)
    .map(d => `<option value="${d}" ${Number(kpi.cycleStartDay || 1) === d ? 'selected' : ''}>每月 ${d} 号</option>`).join('');

  const opsNote = ops.running
    ? `<span class="st-chip scheduled"><span class="spin-dot"></span>${esc(ops.task)}中…</span>`
    : (ops.lastError ? `<span class="st-chip failed"><i>${ico('triangle-alert', { size: 11 })}</i>${esc(ops.lastError)}</span>`
      : (ops.lastResult ? `<span class="st-chip published"><i>${ico('check', { size: 11, stroke: 2.3 })}</i>${esc(ops.lastResult.summary)}（${when(ops.lastResult.at)}）</span>` : '<span class="fine" style="margin:0">随时可手动触发一次只读采集</span>'));

  const runRows = runs.map(run => {
    const [cls, label] = runLabel(run.status);
    const time = run.started_at ? when(run.started_at) : '';
    const listsLabel = formatRunLists(run.lists);
    const listsText = listsLabel ? ` · ${listsLabel}` : '';
    const keptText = run.posts_kept != null ? ` · 入库 ${run.posts_kept} 帖` : '';
    const niceNote = formatRunNote(run.note);
    return `<div class="prow pl-row"><span class="st-chip ${cls}"><i>${label.slice(0, 1)}</i>${label}</span><span>${time}${esc(listsText)}${esc(keptText)}</span>${niceNote ? `<span class="d">${esc(niceNote)}</span>` : ''}</div>`;
  }).join('') || '<div class="empty" style="height:12vh">还没有运行记录</div>';
  const deadRows = dead.map(account => `<div class="prow pl-row"><span class="st-chip failed"><i>!</i>${esc(deadLabel(account.status))}</span><span>${esc(nameOf(account.handle))} (@${esc(account.handle)})${account.detail ? ` · ${esc(account.detail)}` : ''}</span></div>`).join('') || '<div class="fine" style="margin:4px 0">没有失效账号</div>';
  const conflictRows = conflicts.length ? conflicts.map(() => '<div class="prow pl-row"><span class="st-chip awaiting_user"><i>!</i>冲突</span></div>').join('') : '<div class="fine" style="margin:4px 0">没有冲突副本</div>';

  const remTable = remItems.length ? `<div class="tw"><table class="rem-tbl">
    <thead><tr><th class="col-sw">启用</th><th class="col-title">填报事项</th><th class="col-cyc">周期</th><th class="col-aud">适用人员</th><th class="col-st">状态</th><th class="col-note">说明</th><th class="col-act">操作</th></tr></thead>
    <tbody>${remItems.map(r => `<tr>
      <td class="col-sw"><input class="switch" type="checkbox" data-rem-toggle="${esc(r.id)}" ${r.enabled ? 'checked' : ''}></td>
      <td class="col-title">${esc(r.title)}</td>
      <td class="col-cyc"><span class="b-tag win">${esc(r.scheduleText)}</span></td>
      <td class="col-aud">${r.audience ? `<span class="b-tag">${esc(r.audience)}</span>` : '<span style="color:var(--t3)">–</span>'}</td>
      <td class="col-st"><div class="rem-st-wrap">${r.completed ? `<span class="st-chip published"><i>${ico('check', { size: 11, stroke: 2.3 })}</i>本周期已读</span>` : (r.due ? `<span class="st-chip awaiting_user"><i>${ico('triangle-alert', { size: 11 })}</i>今日待办</span>` : `<span class="st-chip idle"><i>${ico('clock', { size: 11 })}</i>未到期</span>`)}${r.notifyTelegram ? '<span class="b-tag time">TG</span>' : ''}</div></td>
      <td class="col-note">${r.note ? esc(r.note) : '<span style="color:var(--t3)">–</span>'}</td>
      <td class="col-act"><button class="btn" type="button" data-rem-del="${esc(r.id)}" style="padding:4px 10px;font-size:12px">删除</button></td>
    </tr>`).join('')}</tbody>
  </table></div>` : '<div class="fine" style="margin:0 0 8px">暂未添加定时提醒规则。展开下方按钮即可自由添加周期填报提醒。</div>';

  after = () => {
    if (!env && !envAutoChecked) {
      envAutoChecked = true;
      postJson('/api/ops', { action: 'env_check' }).then(res => {
        if (S && res.ops) { S.ops = res.ops; if (location.hash === '#/system') render(); }
      }).catch(() => {});
    }
    for (const el of document.querySelectorAll('details[data-fold-id]')) {
      if (el.dataset.foldBound) continue;
      el.dataset.foldBound = '1';
      el.addEventListener('toggle', () => {
        const id = el.dataset.foldId;
        if (el.open) openFolds.add(id);
        else openFolds.delete(id);
      });
    }
  };

  const quotaVal = quota.dayUsed == null ? '未获取' : (quota.dayLeft == null ? `${fmt(quota.dayUsed)} 次` : `${fmt(quota.dayUsed)} / 剩 ${metricText(quota.dayLeft)}`);
  const quotaSub = quota.dayLeft == null ? `今日已调用 · 本分钟上限 ${fmt(quota.minuteCap)}` : `本分钟上限 ${fmt(quota.minuteCap)}`;
  const kpiSummary = kpi.target > 0 ? `目标 ${fmt(kpi.target)}（每月 ${kpi.cycleStartDay || 1} 号起算 · 当前 ${fmt(kpi.actual || 0)}）` : '未设置目标（与大屏月度目标同步）';
  const tgSummary = tg.enabled ? `已启用${tg.chatId ? ` · Chat ${esc(tg.chatId)}` : ''}` : '未启用';
  const aiSummary = ai.enabled ? `已就绪（${esc(ai.model)}）` : '未配置（默认走外部 MCP 客户端）';
  const mcpInfo = S.mcp || { serverName: 'x-matrix-monitor', command: 'node', entryPath: 'mcp.mjs', dataDir: '', tools: [] };
  const mcpJson = JSON.stringify({
    mcpServers: {
      [mcpInfo.serverName || 'x-matrix-monitor']: {
        command: mcpInfo.command || 'node',
        args: [mcpInfo.entryPath || 'mcp.mjs'],
        ...(mcpInfo.dataDir ? { env: { XM_DATA_DIR: mcpInfo.dataDir } } : {}),
      },
    },
  }, null, 2);
  const mcpAgentPrompt = `请帮我把本地的「X 矩阵数据监控」MCP 服务接入到当前 AI 客户端（如 Claude Desktop / Cursor / Codex / T3 Code）：\n1. 在 MCP 配置中加入以下 stdio 服务（仅读取本机数据库与生成运营建议，不执行任何 X 平台写操作）：\n${mcpJson}\n2. 接入后调用一次 get_matrix_overview 校验连通性，并说明当前矩阵账号近 7 天曝光与环比变化。\n注意：主盘工具默认只返回矩阵账号，如需对照参考对标，请使用 compare_benchmarks 工具独立分析，不要将对标账号混入主盘汇总。`;
  const mcpToolsHtml = (mcpInfo.tools || []).map(t => `<div class="mcp-tool"><code>${esc(t.name)}</code><span>${esc(t.description)}</span></div>`).join('');

  const syncSched = S.syncSchedule || { matrix: ['09:30', '21:30'], benchmark: ['10:00'], team: [], defaultMatrix: ['09:30', '21:30'], defaultBenchmark: ['10:00'], defaultTeam: [], isDefault: true };
  const schedSummary = `矩阵 ${(syncSched.matrix || []).join(' / ') || '未设'} · 对标 ${(syncSched.benchmark || []).join(' / ') || '关闭'}${syncSched.team?.length ? ` · 团队 ${syncSched.team.join(' / ')}` : ''}${syncSched.isDefault ? '（默认）' : '（自定义）'}`;

  const autostartAndSchedHtml = `<div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
      <label class="swrow" style="margin:0">
        <input class="switch" type="checkbox" id="toggle-autostart" ${autostart.enabled ? 'checked' : ''} ${autostart.supported ? '' : 'disabled'}>
        <span><b>开机自启</b><span style="color:var(--t3);margin-left:8px;font-size:12.5px">${autostart.supported ? '关闭终端窗口也能持续运行' : '当前仅支持 macOS'}</span></span>
      </label>
    </div>
    <details class="cfg-fold" ${foldAttr('sync-sched')} style="margin:12px 0 0;padding:12px 0 0;border-top:1px solid var(--line)">
      <summary><div class="cfg-fold-hd"><span style="font-size:13.5px;font-weight:600;color:var(--t1)">每日自动定时采集时段</span><span class="mpill">${esc(schedSummary)}</span></div></summary>
      <div class="cfg-fold-body" style="border-top:0;padding-top:8px">
        <div class="fine" style="margin:0 0 8px">按上海时间（HH:MM，逗号分隔）触发只读抓数。默认：矩阵 <b>09:30, 21:30</b>、对标 <b>10:00</b>（launchd 在档位后 5 分钟准点执行；建议矩阵不超过 6 档以保护观察号安全）。</div>
        <div class="btns" style="margin-bottom:8px">
          <button class="btn" type="button" data-sched-preset="default" style="padding:4px 12px;font-size:12px">默认（早晚 2 档）</button>
          <button class="btn" type="button" data-sched-preset="balanced" style="padding:4px 12px;font-size:12px">均衡 4 档（09:30 / 13:30 / 18:30 / 22:30）</button>
          <button class="btn" type="button" data-sched-preset="dense" style="padding:4px 12px;font-size:12px">加密 6 档（每 3 小时）</button>
        </div>
        <div class="grid2">
          <div><label class="lab" for="sched-matrix">矩阵账号采集时段（1–8 档）</label><input class="inp" id="sched-matrix" value="${esc((syncSched.matrix || []).join(', '))}" placeholder="09:30, 21:30"></div>
          <div><label class="lab" for="sched-bench">参考对标采集时段（0–4 档，留空不自动抓对标）</label><input class="inp" id="sched-bench" value="${esc((syncSched.benchmark || []).join(', '))}" placeholder="10:00"></div>
          <div style="grid-column:1/-1"><label class="lab" for="sched-team">团队账号采集时段（0–6 档，留空则仅手动触发）</label><input class="inp" id="sched-team" value="${esc((syncSched.team || []).join(', '))}" placeholder="例如：11:00, 22:00（与个人矩阵配额独立隔离）"></div>
        </div>
        <div class="btns" style="margin-top:10px"><button class="btn pri" type="button" id="sched-save">保存并同步定时任务</button></div>
      </div>
    </details>`;

  const tgFoldHtml = `<details class="panel cfg-fold" ${foldAttr('tg')}>
      <summary><div class="cfg-fold-hd"><h3>Telegram 通知</h3><span class="fine" style="margin:0">${tgSummary}</span></div></summary>
      <div class="cfg-fold-body">
        <label class="swrow" style="margin-top:0"><input class="switch" type="checkbox" id="tg-enabled" ${tg.enabled ? 'checked' : ''}><span>启用新评论 / 爆款起飞 / 异常限流与每日简报推送</span></label>
        <label class="lab" for="tg-token">Bot Token</label>
        <input class="inp" id="tg-token" type="password" autocomplete="off" placeholder="${tg.hasToken ? '已保存，留空保留原 Token' : '从 @BotFather 获取的 Bot Token'}">
        <label class="lab" for="tg-chat">Chat ID</label>
        <input class="inp" id="tg-chat" value="${esc(tg.chatId || '')}" placeholder="接收消息的个人或群组 Chat ID">
        <div class="btns">
          <button class="btn pri" type="button" id="tg-save">保存配置</button>
          <button class="btn" type="button" id="tg-test">测试发送</button>
        </div>
      </div>
    </details>`;

  const aiFoldHtml = `<details class="panel cfg-fold" ${foldAttr('ai')}>
      <summary><div class="cfg-fold-hd"><h3>AI API Key</h3><span class="fine" style="margin:0">${aiSummary}</span></div></summary>
      <div class="cfg-fold-body">
        <div class="fine" style="margin:0 0 8px">保存后将解锁「一键刷新今日 AI 建议」以及页面右下角「AI 运营助手」悬浮问答窗口（仅本机 600 权限保存）。</div>
        <div class="btns" style="margin-bottom:8px">
          <button class="btn" type="button" data-ai-preset="deepseek">DeepSeek</button>
          <button class="btn" type="button" data-ai-preset="openai">OpenAI</button>
          <button class="btn" type="button" data-ai-preset="openrouter">OpenRouter</button>
          <button class="btn" type="button" data-ai-preset="gemini">Gemini 兼容</button>
          <button class="btn" type="button" data-ai-preset="ollama">Ollama 本地</button>
        </div>
        <div class="grid2">
          <div>
            <label class="lab" for="ai-base-url">Base URL</label>
            <input class="inp" id="ai-base-url" value="${esc(ai.baseUrl || '')}" placeholder="例如 https://api.deepseek.com/v1">
          </div>
          <div>
            <label class="lab" for="ai-model">Model 模型名</label>
            <input class="inp" id="ai-model" value="${esc(ai.model || '')}" placeholder="例如 deepseek-chat / gpt-4o-mini">
          </div>
        </div>
        <label class="lab" for="ai-key">API Key（本地 Ollama 可留空）</label>
        <input class="inp" id="ai-key" type="password" autocomplete="off" placeholder="${ai.hasKey ? '已保存，留空保留原 API Key' : '输入你的 API Key（仅保存在本机 600 权限文件）'}">
        <div class="btns" style="margin-top:12px">
          <button class="btn pri" type="button" id="ai-save">保存 AI 配置</button>
          <button class="btn" type="button" id="ai-generate">立即用 AI 生成今日建议</button>
        </div>
      </div>
    </details>`;

  const envFoldHtml = `<details class="panel cfg-fold" ${foldAttr('env')}>
      <summary><div class="cfg-fold-hd"><h3>采集环境与 AI 自动安装引导</h3>${envSummaryTag}</div></summary>
      <div class="cfg-fold-body">
        ${envBody}
        <div class="agent-prompt">
          <div class="agent-prompt-bar">
            <span style="font-size:13px;color:var(--t2)"><b>懒人自动配置</b>：不想手动装环境？一键复制 Prompt 发给 Claude / Codex / Cursor 等 AI Agent 自动帮你装好</span>
            <button class="btn pri" type="button" id="copy-agent-prompt">复制 AI 自动安装 Prompt</button>
          </div>
          <details style="margin-top:6px;border-top:0;padding:4px 0 0">
            <summary style="font-size:12px;color:var(--t3)">预览完整自动安装 Prompt</summary>
            <pre>${esc(AGENT_INSTALL_PROMPT)}</pre>
          </details>
        </div>
      </div>
    </details>`;

  const diagPanelHtml = `<div class="panel" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
      <div class="fine" style="margin:0;flex:1;min-width:260px">包含运行环境、数据库规模、最近采集状态、后端报错与本次会话前端异常（当前前端异常 ${clientErrors.length} 条）。绝不含任何密钥与隐私口令。</div>
      <div class="btns" style="margin:0;flex-shrink:0">
        <button class="btn pri" type="button" id="diag-copy">复制脱敏诊断日志</button>
        <button class="btn" type="button" id="diag-download">下载诊断文件 (.txt)</button>
      </div>
    </div>`;

  // 方案 2A：团队模式「系统」页以团队专属配置为主角，共享底座收进折叠区并标明与个人模式共用同一份，彻底去重
  if (workspaceMode === 'team') {
    const tCfg = S.teamConfig || { selfOwnerName: '我', teamDayCap: 600, frozenCheckDays: 7 };
    const pool = S.observers || { mode: 'local_chrome', total: 0, readyCount: 0, items: [] };
    const poolTileVal = pool.mode === 'pool' ? `${pool.readyCount}/${pool.total} 可用` : '本机 Chrome';
    const poolTileSub = pool.mode === 'pool' ? '只读观察号轮询池' : '未配轮询池，使用单会话';
    return `${healthNotices(S.health || {})}
      <div class="grid g4" style="margin-top:4px">
        ${tile('守护服务', '运行中', '与个人模式共用后台', 'accent-green')}
        ${tile('观察号池', poolTileVal, poolTileSub, 'accent-blue')}
        ${tile('团队日配额', `${fmt(tCfg.teamDayCap)} 次`, `冻结复查每 ${tCfg.frozenCheckDays || 7} 天`, 'accent-indigo')}
        ${tile('AI 助手', ai.enabled ? '已就绪' : '未配置', ai.enabled ? esc(ai.model) : '共用同一份 AI 配置', 'accent-amber')}
      </div>

      ${sec('团队配置与只读观察号池', '仅作用于团队模式 · 与个人矩阵数据物理隔离')}
      ${window.TeamUI ? TeamUI.renderSystemSection(S, foldAttr, { standalone: true }) : ''}

      ${sec('全局系统底座', '与个人模式共用同一份配置（改一次两边同时生效，无需重复设置）')}
      <details class="panel cfg-fold" ${foldAttr('team-shared-base')}>
        <summary><div class="cfg-fold-hd"><h3>开机自启、定时采集、通知与 AI 配置</h3><span class="fine" style="margin:0">开机自启${autostart.enabled ? '已开' : '未开'} · ${esc(schedSummary)}</span></div></summary>
        <div class="cfg-fold-body">
          <div class="ops-bar" style="margin-bottom:4px">
            <button class="btn" type="button" id="ops-env-check">试运行 / 重新体检环境</button>
            <div class="ops-note">${opsNote}</div>
          </div>
          ${autostartAndSchedHtml}
          <div style="display:flex;flex-direction:column;gap:10px;margin-top:14px">
            ${tgFoldHtml}
            ${aiFoldHtml}
            ${envFoldHtml}
          </div>
          <div class="sys-2col" style="margin-top:14px">
            <div class="panel sys-feed" style="grid-column:1/-1">
              <div class="ph"><h3>最近采集动态</h3><span class="note">${runs.length} 条</span></div>
              <div class="sys-scroll">${runRows}</div>
            </div>
          </div>
          <div style="margin-top:14px">${diagPanelHtml}</div>
        </div>
      </details>`;
  }

  return `${healthNotices(S.health || {})}
    <div class="grid g4" style="margin-top:4px">${tile('守护服务', '运行中', '本机常驻监控', 'accent-green')}${tile('Twitter CLI', esc(cliTileVal), esc(cliTileSub), 'accent-blue')}${tile('今日采集调用', quotaVal, quotaSub, 'accent-indigo')}${tile('Telegram 通知', tg.enabled ? '已启用' : '未启用', tg.hasToken ? '已保存 Token' : '尚未配置', 'accent-amber')}</div>

    ${sec('主动采集与开机后台运行', '团队口径与观察号池请切换右上角「团队 → 系统」管理')}
    <div class="panel">
      <div class="ops-bar">
        <button class="btn pri" type="button" data-ops-sync="matrix" ${ops.running ? 'disabled' : ''}>立即采集矩阵账号</button>
        <button class="btn" type="button" data-ops-sync="benchmark" ${ops.running ? 'disabled' : ''}>立即采集参考对标</button>
        <button class="btn" type="button" data-ops-sync="search" ${ops.running ? 'disabled' : ''}>立即做搜索体检</button>
        <button class="btn" type="button" id="ops-env-check">试运行 / 重新体检环境</button>
        <div class="ops-note">${opsNote}</div>
      </div>
      ${autostartAndSchedHtml}
    </div>

    ${sec('定时工作提醒', '')}
    <div class="panel">
      ${remTable}
      <details class="cfg-fold" ${foldAttr('rem-add')} style="margin:10px 0 0;padding:10px 0 0;border-top:1px solid var(--line)">
        <summary><div class="cfg-fold-hd"><span style="font-size:13.5px;font-weight:600;color:var(--accent)">+ 添加新定时提醒</span></div></summary>
        <div class="cfg-fold-body" style="border-top:0;padding-top:6px">
          <div class="grid2">
            <div><label class="lab" for="rem-title">填报事项</label><input class="inp" id="rem-title" placeholder="例如：每周自媒体数据表"></div>
            <div><label class="lab" for="rem-audience">适用人员（可选）</label><input class="inp" id="rem-audience" placeholder="例如：全员 / 常规短剧负责人"></div>
            <div>
              <label class="lab" for="rem-type">提醒周期</label>
              <select class="inp" id="rem-type">
                <option value="daily">每天</option>
                <option value="weekly">每周指定星期</option>
                <option value="every_n_days">每 N 天</option>
                <option value="monthly">每月指定日期</option>
                <option value="month_last_day">每月最后一天</option>
                <option value="once">单次指定日期</option>
              </select>
            </div>
            <div>
              <label class="lab" for="rem-day">周期参数（每周填 1-7；每 N 天填天数；每月填 1-28；每天/月末留空）</label>
              <input class="inp" id="rem-day" placeholder="例如：周五填 5；每 7 天填 7">
            </div>
          </div>
          <label class="lab" for="rem-note">填写说明（可选）</label>
          <input class="inp" id="rem-note" placeholder="例如：选择当周标签页">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-top:10px">
            <label class="swrow" style="margin:0"><input class="switch" type="checkbox" id="rem-tg"><span>到期当天同步推送到 Telegram</span></label>
            <button class="btn pri" type="button" id="rem-add">添加定时提醒</button>
          </div>
        </div>
      </details>
    </div>

    ${sec('高级配置', '')}
    <details class="panel cfg-fold" ${foldAttr('mcp')}>
      <summary><div class="cfg-fold-hd"><h3>MCP 外部 AI 接入（Claude / Cursor / Codex / T3）</h3><span class="st-chip published"><i>${ico('check', { size: 11, stroke: 2.3 })}</i>${(mcpInfo.tools || []).length || 6} 个工具就绪 · 对标隔离</span></div></summary>
      <div class="cfg-fold-body">
        <div class="fine" style="margin:0 0 8px">将下方本地 stdio MCP 配置粘贴到 Claude Desktop、Cursor、Codex 或 T3 Code 后，你的外部 AI 即可直接读取全量矩阵数据、环比走势、发帖热力图、异常诊断与独立对标参考，并写回「今日 AI 建议」。默认工具仅读取矩阵账号，对标账号仅在专用对比工具中独立提供。</div>
        ${mcpToolsHtml ? `<div class="mcp-tools">${mcpToolsHtml}</div>` : ''}
        <div class="agent-prompt" style="border-top:0;margin-top:4px;padding-top:0">
          <div class="agent-prompt-bar">
            <span style="font-size:13px;color:var(--t2)"><b>一键接入配置</b>（已自动填入本机绝对路径）</span>
            <div class="btns" style="margin:0">
              <button class="btn pri" type="button" data-copy="${esc(mcpJson)}">复制 MCP JSON 配置</button>
              <button class="btn" type="button" data-copy="${esc(mcpAgentPrompt)}">复制「让 AI 自动接好 MCP」提示词</button>
            </div>
          </div>
          <pre>${esc(mcpJson)}</pre>
        </div>
      </div>
    </details>

    <details class="panel cfg-fold" ${foldAttr('kpi')}>
      <summary><div class="cfg-fold-hd"><h3>月度曝光 KPI 目标</h3><span class="fine" style="margin:0">${esc(kpiSummary)}</span></div></summary>
      <div class="cfg-fold-body">
        <div class="fine" style="margin:0 0 8px">与大屏「本月曝光 KPI」卡片共用同一份配置，仅统计矩阵账号。</div>
        <label class="lab" for="kpi-target">月度曝光目标（例如 3000000 表示 300 万）</label>
        <input class="inp" id="kpi-target" type="number" min="0" step="10000" value="${kpi.target || ''}" placeholder="输入目标曝光量，填 0 为关闭">
        <div class="btns" style="margin-top:8px">
          <button class="btn" type="button" data-kpi-preset="1000000">100 万</button>
          <button class="btn" type="button" data-kpi-preset="3000000">300 万</button>
          <button class="btn" type="button" data-kpi-preset="5000000">500 万</button>
        </div>
        <label class="lab" for="kpi-start-day">每月起算日</label>
        <select class="inp" id="kpi-start-day">${dayOptions}</select>
        <div class="btns"><button class="btn pri" type="button" id="kpi-save">保存 KPI 目标</button></div>
        <div class="fine">本周期（${esc(kpi.periodStart || '')} ~ ${esc(kpi.periodEnd || '')}）当前累计：<b>${fmt(kpi.actual || 0)}</b></div>
      </div>
    </details>

    ${tgFoldHtml}
    ${aiFoldHtml}
    ${envFoldHtml}

    <div class="sys-2col">
      <div class="panel sys-tasks">
        <div class="ph"><h3>自动定时任务</h3></div>
        <div class="sys-scroll">
          ${(syncSched.matrix || []).map(t => `<div class="prow"><b>每天 ${esc(t)}</b><span>自动采集矩阵账号，刷新粉丝与帖子数据</span></div>`).join('')}
          ${(syncSched.benchmark || []).map(t => `<div class="prow"><b>每天 ${esc(t)}</b><span>自动采集参考对标号数据</span></div>`).join('')}
          ${(syncSched.team || []).map(t => `<div class="prow"><b>每天 ${esc(t)}</b><span>自动采集团队账号（独立配额 + LRU 轮转）</span></div>`).join('')}
          <div class="prow"><b>每 1 分钟</b><span>服务端自动核对名单变更与每日数据库增量备份</span></div>
        </div>
      </div>
      <div class="panel sys-feed">
        <div class="ph"><h3>最近采集动态</h3><span class="note">${runs.length} 条</span></div>
        <div class="sys-scroll">${runRows}</div>
      </div>
    </div>

    ${dead.length || conflicts.length ? `<div class="sys-2col" style="margin-top:14px">
      ${dead.length ? `<div class="panel"><div class="ph"><h3>失效账号</h3><span class="note">${dead.length} 个</span></div>${deadRows}</div>` : ''}
      ${conflicts.length ? `<div class="panel"><div class="ph"><h3>冲突副本</h3><span class="note">${conflicts.length} 份</span></div>${conflictRows}</div>` : ''}
    </div>` : ''}

    ${sec('故障排查与诊断日志', '自动脱敏（抹除密钥、Token 与本机用户名），遇到异常可一键复制或下载发给开发者复现')}
    ${diagPanelHtml}`;
}

function renderReminderModal() {
  const rem = S?.reminders || { items: [], due: [], popupDue: [] };
  if (modalDismissed || !(rem.popupDue || []).length) return '';
  const rows = rem.popupDue.map(r => `<div class="modal-row">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
      <b>${esc(r.title)}</b>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${r.audience ? `<span class="b-tag">${esc(r.audience)}</span>` : ''}<span class="b-tag win">${esc(r.scheduleText)}</span></div>
    </div>
    ${r.note ? `<div class="fine" style="margin:0">${esc(r.note)}</div>` : ''}
    <div class="btns"><button class="btn pri" type="button" data-rem-done="${esc(r.id)}" style="padding:5px 14px;font-size:12.5px">已读</button></div>
  </div>`).join('');
  return `<div class="modal-mask" id="rem-modal">
    <div class="modal-card" role="dialog" aria-modal="true">
      <h3>今日工作提醒</h3>
      <div class="modal-sub">今天有 ${rem.popupDue.length} 项固定填报事项待查看</div>
      <div class="modal-list">${rows}</div>
      <div class="modal-ft">
        <button class="btn" type="button" id="rem-snooze-all">稍后提醒</button>
        <button class="btn pri" type="button" id="rem-done-all">全部已读</button>
      </div>
    </div>
  </div>`;
}

function isEditingForm() {
  if (window.TeamUI?.hasUnsavedForm?.()) return true;
  const ae = document.activeElement;
  return Boolean(ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && /^(wl|kpi|tg|ai|rem|sched|tm|obs|ops|sop|exp)-/.test(ae.id || ''));
}
function render() {
  const activeEl = document.activeElement;
  const focusKeep = activeEl && activeEl.id === 'tm-ac-search'
    ? { id: activeEl.id, start: activeEl.selectionStart, end: activeEl.selectionEnd }
    : null;
  const defaultHash = workspaceMode === 'team' ? '#/team/overview' : '#/screen';
  const hash = location.hash || defaultHash;
  const parts = hash.slice(2).split('/');
  const key = parts[0] || (workspaceMode === 'team' ? 'team' : 'screen');
  if (key === 'team' && workspaceMode !== 'team') {
    workspaceMode = 'team';
    try { localStorage.setItem('xm_workspace_mode', 'team'); } catch { /* 忽略 */ }
  } else if (['screen', 'ops', 'matrix', 'traffic', 'calendar', 'watchlist', 'posts', 'post'].includes(key) && workspaceMode !== 'personal') {
    workspaceMode = 'personal';
    try { localStorage.setItem('xm_workspace_mode', 'personal'); } catch { /* 忽略 */ }
  }
  const teamSub = parts[1] || 'overview';
  const teamViews = {
    overview: () => TeamUI.renderOverview(S, render),
    weekly: () => TeamUI.renderWeekly(S, render),
    rankings: () => TeamUI.renderRankings(S, render),
    accounts: () => TeamUI.renderAccounts(S, render),
  };
  const views = {
    screen: vScreen,
    ops: vOps,
    matrix: vMatrix,
    traffic: vTraffic,
    calendar: vCalendar,
    watchlist: vWatchlist,
    system: vSystem,
    posts: () => vPosts(parts[1] ? decodeURIComponent(parts[1]) : ''),
    post: () => vPostDetail(parts[1] ? decodeURIComponent(parts[1]) : ''),
    team: () => (teamViews[teamSub] || teamViews.overview)(),
  };
  const view = views[key] || (workspaceMode === 'team' ? views.team : vScreen);
  const navActive = key === 'team'
    ? `team-${teamViews[teamSub] ? teamSub : 'overview'}`
    : (key === 'posts' || key === 'post' ? 'matrix' : (views[key] ? key : 'screen'));
  after = () => {};
  $('#app').innerHTML = topbar(S, navActive, workspaceMode) + view() + renderReminderModal();
  after();
  window.FX?.afterRender?.(navActive);
  if (focusKeep) {
    const nextEl = document.getElementById(focusKeep.id);
    if (nextEl) {
      nextEl.focus();
      try { nextEl.setSelectionRange(focusKeep.start ?? nextEl.value.length, focusKeep.end ?? nextEl.value.length); } catch { /* 忽略 */ }
    }
  }
  syncProbePoll();
  renderAiWidget(navActive);
}

// 方案 7A：右下角克制悬浮 AI 助手（仅在配置了 AI API Key 时渲染，未配置完全隐身）
const aiChat = {
  open: false,
  busy: false,
  mode: 'personal',
  page: 'screen',
  messages: [],
  draft: '',
};

function aiQuickPrompts(mode, page) {
  if (mode === 'team') {
    return ['本周团队整体表现如何？', '哪些账号或成员异常最多？', '下周团队运营重点是什么？'];
  }
  if (page === 'ops') {
    return ['解释一下今天的 AI 建议', '红牌账号优先怎么处理？', '给今天下一条发帖写 3 条首评'];
  }
  return ['近 7 天哪个号表现最好？', '哪些账号目前风险最高？', '今天最值得做的 3 件事'];
}

function formatAiReplyHtml(text = '') {
  return esc(String(text || '').trim())
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\n/g, '<br>');
}

function ensureAiWidgetRoot() {
  let root = document.getElementById('ai-widget-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'ai-widget-root';
    document.body.appendChild(root);
  }
  return root;
}

function renderAiWidget(pageKey = aiChat.page) {
  aiChat.page = pageKey || aiChat.page;
  const root = ensureAiWidgetRoot();
  if (!S?.ai?.enabled) {
    root.innerHTML = '';
    return;
  }
  // 切换个人/团队模式时自动清空上一次不同工作区的对话，保证数据隔离
  if (aiChat.mode !== workspaceMode) {
    aiChat.mode = workspaceMode;
    aiChat.messages = [];
  }
  if (!aiChat.open) {
    root.innerHTML = `<button type="button" class="ai-fab" id="ai-fab-btn" aria-label="打开 AI 运营助手" data-tip="随手问 AI（基于当前${workspaceMode === 'team' ? '团队' : '个人'}真实数据）">${ico('sparkles', { size: 19 })}</button>`;
    return;
  }
  const quickBtns = aiQuickPrompts(workspaceMode, aiChat.page)
    .map(q => `<button type="button" class="ai-quick-btn" data-ai-quick="${esc(q)}" ${aiChat.busy ? 'disabled' : ''}>${esc(q)}</button>`)
    .join('');

  const bodyHtml = aiChat.messages.length
    ? aiChat.messages.map(m => `<div class="ai-msg ${m.role === 'user' ? 'is-user' : 'is-ai'}"><div class="ai-bubble">${m.role === 'user' ? esc(m.content) : formatAiReplyHtml(m.content)}</div></div>`).join('')
    : `<div class="ai-welcome">
        <div class="ai-welcome-t">你可以直接问我关于当前${workspaceMode === 'team' ? '团队' : '个人矩阵'}数据、异常诊断或实操建议的问题。</div>
        <div class="ai-quick-list">${quickBtns}</div>
      </div>`;

  const typingHtml = aiChat.busy
    ? '<div class="ai-msg is-ai"><div class="ai-bubble is-busy"><span class="spin-dot"></span><span>正在结合最新数据思考…</span></div></div>'
    : '';

  root.innerHTML = `<div class="ai-chat-pop panel" role="dialog" aria-label="AI 运营助手">
    <div class="ai-chat-hd">
      <div class="ai-chat-id">
        ${icoBox('sparkles', 'accent', 14)}
        <b>AI 运营助手</b>
        <span class="b-tag">${workspaceMode === 'team' ? '团队数据' : '个人数据'}</span>
      </div>
      <div class="ai-chat-tools">
        ${aiChat.messages.length ? `<button type="button" class="ops-link-btn" id="ai-chat-clear" style="font-size:12px">清空</button>` : ''}
        <button type="button" class="ico-btn" id="ai-chat-close" aria-label="关闭">${ico('x', { size: 15 })}</button>
      </div>
    </div>
    <div class="ai-chat-body" id="ai-chat-body">${bodyHtml}${typingHtml}</div>
    <form class="ai-chat-ft" id="ai-chat-form">
      <input class="inp" id="ai-chat-input" type="text" value="${esc(aiChat.draft)}" placeholder="输入问题，回车发送…" autocomplete="off" ${aiChat.busy ? 'disabled' : ''}>
      <button type="submit" class="btn pri sm" id="ai-chat-send" ${aiChat.busy ? 'disabled' : ''}>发送</button>
    </form>
  </div>`;
  const sc = document.getElementById('ai-chat-body');
  if (sc) sc.scrollTop = sc.scrollHeight;
}

async function sendAiChatQuestion(rawText) {
  const q = String(rawText || '').trim();
  if (!q || aiChat.busy) return;
  const history = aiChat.messages.slice(-6);
  aiChat.messages.push({ role: 'user', content: q });
  aiChat.draft = '';
  aiChat.busy = true;
  renderAiWidget();
  try {
    const res = await postJson('/api/ai', {
      action: 'chat',
      question: q,
      history,
      mode: workspaceMode,
      page: aiChat.page,
    });
    aiChat.messages.push({ role: 'assistant', content: res.reply || '暂无回答' });
  } catch (err) {
    aiChat.messages.push({ role: 'assistant', content: `请求失败：${err.message}` });
  } finally {
    aiChat.busy = false;
    renderAiWidget();
    document.getElementById('ai-chat-input')?.focus();
  }
}
function syncProbePoll() {
  const needPoll = (S?.watchlist || []).some(item => item.status === 'checking')
    || Boolean(S?.ops?.running)
    || Boolean(S?.teamProbe?.active)
    || Boolean(window.TeamUI?.hasPendingProbe?.());
  if (needPoll && !probePollTimer) {
    probePollTimer = setInterval(() => {
      if (document.hidden || isEditingForm()) return;
      if (S?.teamProbe?.active || window.TeamUI?.hasPendingProbe?.()) window.TeamUI?.invalidate();
      load();
    }, 2000);
  } else if (!needPoll && probePollTimer) {
    clearInterval(probePollTimer);
    probePollTimer = null;
  }
}
let lastRunSig = '';
async function load() {
  try {
    const next = await api('/api/status');
    const sig = `${next.runs?.[0]?.run_id || ''}|${next.ops?.finishedAt || ''}|${next.teamProbe?.seq ?? 0}`;
    if (lastRunSig && sig !== lastRunSig) {
      postCache.clear();
      calCache.clear();
      window.TeamUI?.invalidate();
      window.OpsUI?.invalidate();
    }
    lastRunSig = sig;
    S = next;
    render();
    syncProbePoll();
  } catch (error) {
    if (!S) $('#app').innerHTML = `<div class="empty" style="height:60vh">连不上本服务（${esc(error.message)}）</div>`;
  }
}
document.addEventListener('click', async (event) => {
  if (event.target.closest?.('#ai-fab-btn')) {
    aiChat.open = true;
    renderAiWidget();
    document.getElementById('ai-chat-input')?.focus();
    return;
  }
  if (event.target.closest?.('#ai-chat-close')) {
    aiChat.open = false;
    renderAiWidget();
    return;
  }
  if (event.target.closest?.('#ai-chat-clear')) {
    aiChat.messages = [];
    aiChat.draft = '';
    renderAiWidget();
    return;
  }
  const aiQuick = event.target.closest?.('[data-ai-quick]');
  if (aiQuick) {
    sendAiChatQuestion(aiQuick.dataset.aiQuick);
    return;
  }
  const themeBtn = event.target.closest?.('[data-theme-toggle]');
  if (themeBtn && window.FX?.toggleTheme) {
    const next = window.FX.toggleTheme();
    toast(next === 'dark' ? '已切换至星辰深色' : '已切换至白天浅色', 1500);
    render();
    return;
  }
  const openOpt = document.querySelector('details.opt-pop[open]');
  if (openOpt && !openOpt.contains(event.target)) openOpt.removeAttribute('open');
  const wsBtn = event.target.closest('[data-ws-mode]');
  if (wsBtn) {
    setWorkspaceMode(wsBtn.dataset.wsMode, { navigate: true });
    return;
  }
  if (window.TeamUI && await TeamUI.handleClick(event, { render, load })) return;
  if (window.OpsUI && await OpsUI.handleClick(event, { render, load })) return;
  if (event.target.id === 'rem-done-all') {
    modalDismissed = true;
    try { await postJson('/api/reminders', { action: 'complete_all' }); toast('已全部标为已读'); await load(); }
    catch (error) { toast(error.message); render(); }
    return;
  }
  if (event.target.id === 'rem-snooze-all') {
    modalDismissed = true;
    try { await postJson('/api/reminders', { action: 'snooze_all' }); await load(); }
    catch { render(); }
    return;
  }
  const remDoneBtn = event.target.closest('[data-rem-done]');
  if (remDoneBtn) {
    remDoneBtn.disabled = true;
    try {
      await postJson('/api/reminders', { action: 'complete', id: remDoneBtn.dataset.remDone });
      toast('已标为已读');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (remDoneBtn.isConnected) remDoneBtn.disabled = false; }
    return;
  }
  if (event.target.id === 'rem-add') {
    event.target.disabled = true;
    try {
      const scheduleType = $('#rem-type').value;
      const rawDay = ($('#rem-day').value || '').trim();
      const payload = {
        action: 'add',
        title: $('#rem-title').value,
        audience: $('#rem-audience')?.value || '',
        note: $('#rem-note')?.value || '',
        scheduleType,
        dayOfWeek: scheduleType === 'weekly' ? Number(rawDay || 5) : 5,
        intervalDays: scheduleType === 'every_n_days' ? Number(rawDay || 7) : 7,
        dayOfMonth: scheduleType === 'monthly' ? Number(rawDay || 1) : 1,
        onceDate: scheduleType === 'once' ? rawDay : '',
        notifyTelegram: $('#rem-tg').checked,
      };
      await postJson('/api/reminders', payload);
      toast('已添加定时工作提醒');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  const remDelBtn = event.target.closest('[data-rem-del]');
  if (remDelBtn) {
    if (!confirm('删除这条定时提醒规则？')) return;
    try {
      await postJson('/api/reminders', { action: 'delete', id: remDelBtn.dataset.remDel });
      toast('已删除提醒规则');
      await load();
    } catch (error) { toast(error.message); }
    return;
  }
  const pauseBtn = event.target.closest('[data-pause]');
  if (pauseBtn) {
    const handle = pauseBtn.dataset.pause;
    const reason = prompt(`暂搁 @${handle}（保留历史数据，不计入主盘与 KPI）。可填写原因：`, '疑似限流，暂搁观察');
    if (reason === null) return;
    try {
      await postWatch({ action: 'pause', handle, reason });
      toast('已暂搁，历史数据已保留');
      await load();
    } catch (error) { toast(error.message); }
    return;
  }
  const resumeBtn = event.target.closest('[data-resume]');
  if (resumeBtn) {
    resumeBtn.disabled = true;
    try {
      await postWatch({ action: 'resume', handle: resumeBtn.dataset.resume });
      toast('已恢复运营');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (resumeBtn.isConnected) resumeBtn.disabled = false; }
    return;
  }
  const cardLink = event.target.closest('[data-card-href]');
  if (cardLink && !event.target.closest('a,button,.anom-chip')) {
    location.hash = cardLink.dataset.cardHref;
    return;
  }
  const editNoteBtn = event.target.closest('[data-edit-note]');
  if (editNoteBtn) {
    const handle = editNoteBtn.dataset.editNote;
    const cur = editNoteBtn.dataset.curNote || '';
    const nextNote = prompt(`修改 @${handle} 的备注（留空可清空）：`, cur);
    if (nextNote === null || nextNote.trim() === cur.trim()) return;
    try {
      await postWatch({ action: 'note', handle, note: nextNote.trim() });
      toast('备注已保存');
      await load();
    } catch (error) { toast(error.message); }
    return;
  }
  const editGroupBtn = event.target.closest('[data-edit-group]');
  if (editGroupBtn) {
    const handle = editGroupBtn.dataset.editGroup;
    const cur = editGroupBtn.dataset.curGroup || '';
    const isBench = editGroupBtn.dataset.curList === 'benchmark';
    const nextGroup = prompt(`修改 @${handle} 的分组（如：${isBench ? '对标 / 短剧对标 / 真人对标' : '短剧 / 真人'}）：`, cur || (isBench ? '对标' : ''));
    if (nextGroup === null || nextGroup.trim() === cur.trim()) return;
    try {
      await postWatch({ action: 'meta', handle, group: nextGroup.trim() });
      toast('分组已更新');
      await load();
    } catch (error) { toast(error.message); }
    return;
  }
  const editNameBtn = event.target.closest('[data-edit-name]');
  if (editNameBtn) {
    const handle = editNameBtn.dataset.editName;
    const cur = editNameBtn.dataset.curName || '';
    const nextName = prompt(`修改 @${handle} 的名称（留空则显示 @handle）：`, cur);
    if (nextName === null || nextName.trim() === cur.trim()) return;
    try {
      await postWatch({ action: 'meta', handle, display_name: nextName.trim() });
      toast('名称已更新');
      await load();
    } catch (error) { toast(error.message); }
    return;
  }
  if (event.target.id === 'cal-prev') {
    calMonth = shiftMonth(calMonth || shanghaiYmd(new Date()).slice(0, 7), -1);
    calSelectedDay = '';
    render();
    return;
  }
  if (event.target.id === 'cal-next') {
    calMonth = shiftMonth(calMonth || shanghaiYmd(new Date()).slice(0, 7), 1);
    calSelectedDay = '';
    render();
    return;
  }
  if (event.target.id === 'cal-today') {
    const today = shanghaiYmd(new Date());
    calMonth = today.slice(0, 7);
    calSelectedDay = today;
    render();
    return;
  }
  const calDayEl = event.target.closest('[data-cal-day]');
  if (calDayEl) {
    calSelectedDay = calDayEl.dataset.calDay;
    render();
    return;
  }
  const kpiPreset = event.target.closest('[data-kpi-preset]');
  if (kpiPreset) {
    const inp = $('#kpi-target');
    if (inp) inp.value = kpiPreset.dataset.kpiPreset;
    return;
  }
  if (event.target.id === 'kpi-save') {
    event.target.disabled = true;
    try {
      await postJson('/api/kpi', {
        monthlyImpressionsTarget: Number($('#kpi-target').value || 0),
        cycleStartDay: Number($('#kpi-start-day').value || 1),
      });
      toast('月度 KPI 目标已保存');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  if (event.target.id === 'tg-save') {
    event.target.disabled = true;
    try {
      await postJson('/api/telegram', {
        enabled: $('#tg-enabled').checked,
        botToken: $('#tg-token').value,
        chatId: $('#tg-chat').value,
      });
      toast('Telegram 配置已保存');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  if (event.target.id === 'tg-test') {
    event.target.disabled = true;
    try {
      await postJson('/api/telegram', { action: 'test' });
      toast('测试消息已发送到 Telegram');
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  if (event.target.id === 'ops-env-check') {
    event.target.disabled = true;
    try {
      const res = await postJson('/api/ops', { action: 'env_check' });
      if (S && res.ops) S.ops = res.ops;
      toast(res.env?.authenticated ? `环境就绪：@${res.env.username}` : (res.env?.error || '体检完成'));
      render();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  const schedPreset = event.target.closest('[data-sched-preset]');
  if (schedPreset) {
    const map = {
      default: { m: '09:30, 21:30', b: '10:00' },
      balanced: { m: '09:30, 13:30, 18:30, 22:30', b: '10:00' },
      dense: { m: '09:00, 12:00, 15:00, 18:00, 21:00, 23:30', b: '10:00' },
    };
    const p = map[schedPreset.dataset.schedPreset];
    if (p) {
      if ($('#sched-matrix')) $('#sched-matrix').value = p.m;
      if ($('#sched-bench')) $('#sched-bench').value = p.b;
    }
    return;
  }
  if (event.target.id === 'sched-save') {
    event.target.disabled = true;
    try {
      const res = await postJson('/api/ops', {
        action: 'schedule',
        matrix: $('#sched-matrix')?.value || '',
        benchmark: $('#sched-bench')?.value || '',
        team: $('#sched-team')?.value ?? '',
      });
      toast(res.message || '已保存定时采集时段');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  const syncBtn = event.target.closest('[data-ops-sync]');
  if (syncBtn) {
    syncBtn.disabled = true;
    try {
      await postJson('/api/ops', { action: 'sync', scope: syncBtn.dataset.opsSync });
      toast('已启动后台采集任务');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (syncBtn.isConnected) syncBtn.disabled = false; }
    return;
  }
  if (event.target.id === 'diag-copy' || event.target.id === 'diag-download') {
    const isDownload = event.target.id === 'diag-download';
    event.target.disabled = true;
    try {
      const res = await api('/api/diagnostics');
      const redactClient = (s) => String(s || '')
        .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
        .replace(/(xm_key=|auth_token=|ct0=)[^;\s"'&]+/gi, '$1[REDACTED]');
      const clientBlock = [
        '',
        '--- 前端运行时信息 ---',
        `页面路由: ${redactClient(location.hash || '#/screen')}`,
        `视口: ${window.innerWidth}x${window.innerHeight} · UA: ${navigator.userAgent}`,
        `前端捕获异常 (${clientErrors.length} 条):`,
        clientErrors.length ? redactClient(clientErrors.join('\n')) : '(无前端异常)',
      ].join('\n');
      const fullText = `${res.text || ''}\n${clientBlock}\n`;
      if (isDownload) {
        const blob = new Blob([fullText], { type: 'text/plain;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `x-matrix-diagnostics-${shanghaiYmd(new Date())}.txt`;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        toast('已下载脱敏诊断日志');
      } else {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(fullText);
        } else {
          const ta = document.createElement('textarea');
          ta.value = fullText;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.append(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        toast('已复制脱敏诊断日志到剪贴板');
      }
    } catch (error) { toast(error.message || '导出失败，可尝试下载诊断文件'); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  if (event.target.id === 'copy-agent-prompt') {
    try { await navigator.clipboard.writeText(AGENT_INSTALL_PROMPT); toast('已复制 AI 自动安装 Prompt'); }
    catch { toast('请展开下方文本手动复制'); }
    return;
  }
  const aiPresetBtn = event.target.closest('[data-ai-preset]');
  if (aiPresetBtn) {
    const preset = AI_PRESETS[aiPresetBtn.dataset.aiPreset];
    if (preset) {
      if ($('#ai-base-url')) $('#ai-base-url').value = preset.baseUrl;
      if ($('#ai-model')) $('#ai-model').value = preset.model;
      toast(`已填入 ${aiPresetBtn.textContent} 预设`);
    }
    return;
  }
  if (event.target.id === 'ai-save') {
    event.target.disabled = true;
    try {
      await postJson('/api/ai', {
        enabled: true,
        baseUrl: $('#ai-base-url').value,
        model: $('#ai-model').value,
        apiKey: $('#ai-key').value,
      });
      toast('AI 接口配置已保存');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  if (event.target.id === 'ai-generate') {
    event.target.disabled = true;
    const oldText = event.target.textContent;
    event.target.textContent = '正在分析生成中…';
    try {
      await postJson('/api/ai', { action: 'generate' });
      toast('已生成最新今日 AI 建议，去运营页查看');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) { event.target.disabled = false; event.target.textContent = oldText; } }
    return;
  }
  const copyBtn = event.target.closest('[data-copy]');
  if (copyBtn) {
    try { await navigator.clipboard.writeText(copyBtn.dataset.copy); toast('已复制到剪贴板'); }
    catch { toast('请手动选中复制'); }
    return;
  }
  const screenRangeTab = event.target.closest('[data-screen-range]');
  if (screenRangeTab) {
    screenRange = screenRangeTab.dataset.screenRange;
    Editorial.resetTrendZoom?.();
    render();
    return;
  }
  const trendZoomBtn = event.target.closest('[data-trend-zoom]');
  if (trendZoomBtn) {
    Editorial.zoomTrend?.(trendZoomBtn.dataset.trendZoom);
    return;
  }
  const fanZoomBtn = event.target.closest('[data-fan-zoom]');
  if (fanZoomBtn) {
    Editorial.zoomFans?.(fanZoomBtn.dataset.fanZoom);
    return;
  }
  const fanModeTab = event.target.closest('[data-fan-mode]');
  if (fanModeTab) {
    fanMode = fanModeTab.dataset.fanMode;
    render();
    return;
  }
  const fanToggleBtn = event.target.closest('[data-fan-toggle]');
  if (fanToggleBtn) {
    const h = fanToggleBtn.dataset.fanToggle;
    if (fanHidden.has(h)) fanHidden.delete(h);
    else fanHidden.add(h);
    Editorial.drawMatrix(S, { range: matrixRange, showHandle, showNote, slotScope, slotLang, slotMode, slotMetric, slotRange, fanMode: 'delta', fanHidden, benchOpen });
    return;
  }
  const slotMetricTab = event.target.closest('[data-slot-metric]');
  if (slotMetricTab) {
    slotMetric = slotMetricTab.dataset.slotMetric;
    render();
    return;
  }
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
  const quadBtn = event.target.closest('[data-quad-scale]');
  if (quadBtn) {
    quadScale = quadBtn.dataset.quadScale === 'linear' ? 'linear' : 'sqrt';
    render();
    return;
  }
  const reportTab = event.target.closest('[data-report]');
  if (reportTab) {
    reportKind = reportTab.dataset.report;
    render();
    return;
  }
  if (event.target.id === 'report-copy-md') {
    const rep = S?.reports?.[reportKind];
    if (!rep) return;
    try {
      await navigator.clipboard.writeText(buildReportMarkdown(rep));
      toast('已复制 Markdown 复盘摘要');
    } catch { toast('浏览器未授权剪贴板，请手动复制'); }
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
  const restoreBtn = event.target.closest('[data-restore-removed]');
  if (restoreBtn) {
    restoreBtn.disabled = true;
    try {
      await postWatch({
        action: 'add',
        handle: restoreBtn.dataset.restoreRemoved,
        list: restoreBtn.dataset.restoreList || 'matrix',
        group: restoreBtn.dataset.restoreGroup || '',
        display_name: restoreBtn.dataset.restoreName || '',
        note: restoreBtn.dataset.restoreNote || '',
        probe: true,
      });
      toast('已恢复监控，正在后台检测状态');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (restoreBtn.isConnected) restoreBtn.disabled = false; }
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
  if (window.TeamUI && TeamUI.handleChange(event, { render, load })) return;
  const input = event.target;
  if (input.id === 'cal-month-pick') {
    calMonth = input.value;
    calSelectedDay = '';
    render();
    return;
  }
  if (input.id === 'toggle-handle-id') {
    showHandle = input.checked;
    try { localStorage.setItem('xm_show_handle', showHandle ? '1' : '0'); } catch { /* 忽略隐私模式限制 */ }
    render();
    return;
  }
  if (input.id === 'toggle-note-col') {
    showNote = input.checked;
    try { localStorage.setItem('xm_show_note', showNote ? '1' : '0'); } catch { /* 忽略隐私模式限制 */ }
    render();
    return;
  }
  if (input.id === 'toggle-growth-col') {
    showGrowth = input.checked;
    try { localStorage.setItem('xm_show_growth', showGrowth ? '1' : '0'); } catch { /* 忽略隐私模式限制 */ }
    render();
    return;
  }
  if (input.id === 'toggle-autostart') {
    input.disabled = true;
    try {
      const res = await postJson('/api/ops', { action: 'autostart', enabled: input.checked });
      toast(res.message || (input.checked ? '已开启开机自启' : '已关闭开机自启'));
      await load();
    } catch (error) {
      toast(error.message);
      input.checked = !input.checked;
      input.disabled = false;
    }
    return;
  }
  if (input.matches?.('[data-rem-toggle]')) {
    input.disabled = true;
    try {
      await postJson('/api/reminders', { action: 'toggle', id: input.dataset.remToggle, enabled: input.checked });
      await load();
    } catch (error) {
      toast(error.message);
      input.checked = !input.checked;
      input.disabled = false;
    }
    return;
  }
  if (input.matches?.('[data-edit-list]')) {
    const handle = input.dataset.editList;
    const list = input.value;
    input.disabled = true;
    try {
      await postWatch({ action: 'meta', handle, list });
      toast(list === 'benchmark' ? '已切换为「对标」' : '已切换为「矩阵」');
      await load();
    } catch (error) {
      toast(error.message);
      render();
    }
    return;
  }
  if (input.matches?.('[data-lifecycle]')) {
    const handle = input.dataset.lifecycle;
    const state = input.value;
    let reason = '';
    if (state === 'paused' || state === 'archived') {
      const label = state === 'archived' ? '归档' : '暂搁';
      const typed = prompt(`将 @${handle} 设为「${label}」（保留历史数据，不计入主盘与 KPI）。可填写原因：`, state === 'archived' ? '已归档，保留历史复盘' : '疑似限流，暂搁观察');
      if (typed === null) { render(); return; }
      reason = typed;
    }
    input.disabled = true;
    try {
      await postWatch({ action: 'lifecycle', handle, state, reason });
      const labels = { active: '运营中', warming: '养号中', paused: '暂搁', archived: '已归档' };
      toast(`已切换为「${labels[state] || state}」`);
      await load();
    } catch (error) {
      toast(error.message);
      render();
    }
    return;
  }
  if (input.matches?.('[data-ops-sop]')) {
    const handle = input.dataset.opsSop;
    const sopId = input.value;
    input.disabled = true;
    try {
      const res = await postJson('/api/ops', { action: 'account_meta', handle, sopId });
      window.OpsUI?.invalidate();
      toast(res.autoLoggedExp ? '已切换 SOP，并自动抓拍变量实验基线' : '已更新 SOP 策略');
      await load();
    } catch (error) {
      toast(error.message);
      render();
    }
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
  let clues = [];
  try { clues = JSON.parse(chipEl.dataset.tipClues || '[]'); } catch { clues = []; }
  const cluesHtml = Array.isArray(clues) && clues.length
    ? `<div class="ap-clues"><div class="ap-clues-hd">可能诱因线索（数据排查，仅供参考）</div><ul>${clues.map(c => `<li>${esc(c)}</li>`).join('')}</ul></div>`
    : '';
  const fmtLine = (line) => {
    const s = String(line || '');
    const idx = s.indexOf('：');
    if (idx > 0 && idx <= 20) return `<b>${esc(s.slice(0, idx + 1))}</b>${esc(s.slice(idx + 1))}`;
    return esc(s);
  };
  anomPopEl.className = level;
  anomPopEl.innerHTML = `<div class="ap-hd"><b>${esc(title)}</b><span>${esc(badge)}</span></div><ul>${lines.map(line => `<li>${fmtLine(line)}</li>`).join('')}</ul>${cluesHtml}`;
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
document.addEventListener('input', (event) => {
  if (event.target?.id === 'ai-chat-input') {
    aiChat.draft = event.target.value;
    return;
  }
  if (window.TeamUI) TeamUI.handleInput(event, { render, load });
});
document.addEventListener('submit', (event) => {
  if (event.target?.id === 'ai-chat-form') {
    event.preventDefault();
    const val = document.getElementById('ai-chat-input')?.value || aiChat.draft;
    sendAiChatQuestion(val);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && aiChat.open) {
    aiChat.open = false;
    renderAiWidget();
  }
});
addEventListener('scroll', hideAnomPop, true);
addEventListener('hashchange', () => { hideAnomPop(); window.TeamUI?.closeDrawer?.(); if (S) { render(); scrollTo(0, 0); } });
addEventListener('resize', () => { hideAnomPop(); after(); });
load();
setInterval(() => { if (!document.hidden && S && !isEditingForm() && !window.TeamUI?.isDrawerOpen?.()) load(); }, 60000);
