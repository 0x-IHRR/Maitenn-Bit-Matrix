// 页面框架沿用麦田的 render / load。四个视图在这一步都是空的，只读，不提交。
let S = null;
let after = () => {};
let reportKind = 'day';
const tile = (lab, val, sub = '') => `<div class="panel tile"><div class="lab">${lab}</div><div class="val">${val}</div><div class="dl">${sub}</div></div>`;
const sec = (title, note = '') => `<div class="sec"><h2>${title}</h2><span class="note">${note}</span></div>`;

function vMatrix() {
  after = () => Editorial.drawMatrix(S);
  return Editorial.matrix(S);
}
function kindLabel(kind) {
  return { original: '原创', quote: '引用', self_reply: '串推' }[kind] || kind || '未获取';
}
function vPosts(handle) {
  const all = S.posts || [];
  const posts = handle ? all.filter(post => post.handle === handle) : all;
  const body = posts.map(post => `<tr>
      <td><a href="#/posts/${encodeURIComponent(post.handle)}">@${esc(post.handle)}</a></td>
      <td>${kindLabel(post.kind)}</td>
      <td>${esc((post.text || '').slice(0, 42)) || '–'}</td>
      <td>${viralChips(post.viral) || '<span style="color:var(--t3)">–</span>'}</td>
      <td class="n">${metricCell(post.impressions, post.source, false, post.dataTime ? when(post.dataTime) : '')}</td>
      <td class="n">${metricCell(post.likes, post.source, false, post.dataTime ? when(post.dataTime) : '')}</td>
      <td class="n">${metricCell(post.reposts, post.source, false, post.dataTime ? when(post.dataTime) : '')}</td>
      <td class="n">${metricCell(post.replies, post.source, false, post.dataTime ? when(post.dataTime) : '')}</td>
      <td class="n">${metricCell(post.quotes, post.source, false, post.dataTime ? when(post.dataTime) : '')}</td>
      <td class="n">${metricCell(post.bookmarks, post.source, false, post.dataTime ? when(post.dataTime) : '')}</td>
      <td>${sourceText(post.source, false)}</td>
      <td>${post.dataTime ? when(post.dataTime) : '未获取'}</td>
    </tr>`).join('') || '<tr><td colspan="12"><div class="empty" style="height:24vh">还没有帖子。</div></td></tr>';
  return `<div class="h1">帖子明细</div><p class="lead">${handle ? `@${esc(handle)} 的保留帖。` : '全部保留帖。'}浏览没取到就写未获取，不填 0。爆款两种口径都标出来。</p>
    ${sec(handle ? `@${esc(handle)}` : '全部账号', `<a href="#/matrix">返回矩阵</a>`)}
    <div class="panel"><div class="tw"><table><thead><tr><th>账号</th><th>类型</th><th>正文</th><th>爆款</th><th class="n">浏览</th><th class="n">赞</th><th class="n">转</th><th class="n">评</th><th class="n">引用</th><th class="n">收藏</th><th>来源</th><th>数据时间</th></tr></thead><tbody>${body}</tbody></table></div>
    <p class="fine">爆款(>20万)：浏览超过 20 万。爆款(相对中位数)：至少达到该号 28 天中位数的 5 倍，并且不少于 5000。</p></div>`;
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
    return `<div class="h1">流量</div><p class="lead">日报、周报、月报只重算已经入库的数，不会去拉新数据。</p>
      ${sec('复盘', '日 / 周 / 月')}
      <div class="panel">${tabs}${button}<div class="site-off empty" style="height:24vh">这一档还没有复盘。点生成，按库里的快照重算。</div></div>`;
  }
  const rows = report.rows || [];
  const body = rows.map(row => `<tr>
      <td><a href="#/posts/${encodeURIComponent(row.handle)}"><b>@${esc(row.handle)}</b></a>${row.displayName ? `<div class="fine">${esc(row.displayName)}</div>` : ''}</td>
      <td>${esc(row.group) || '未分组'}</td>
      <td class="n">${metricCell(row.followers, 'A', false, '')}</td>
      <td class="n">${growthText(row.growth)}</td>
      <td class="n">${row.posts.original} / ${row.posts.quote} / ${row.posts.self_reply}</td>
      <td class="n">${metricCell(row.impressions, 'A', false, '')}</td>
      <td class="n">${row.engagementRate == null ? '<span style="color:var(--t3)">未获取</span>' : `${esc(row.engagementRate)}%`}</td>
      <td>${row.top?.url ? `<a href="${esc(row.top.url)}">${esc(row.top.url)}</a><div class="fine">浏览 ${metricText(row.top.impressions)} · 赞 ${metricText(row.top.likes)} · 转 ${metricText(row.top.reposts)} · 评 ${metricText(row.top.replies)} · 藏 ${metricText(row.top.bookmarks)}</div>` : '<span style="color:var(--t3)">未获取</span>'}</td>
      <td>${viralChips({ absolute: row.viralAbsolute > 0, relative: row.viralRelative > 0 }) || '<span style="color:var(--t3)">–</span>'}<div class="fine">甲 ${row.viralAbsolute} / 乙 ${row.viralRelative}</div></td>
      ${report.kind === 'day' ? '' : `<td class="n">${row.median == null ? '<span style="color:var(--t3)">未获取</span>' : esc(Number(row.median).toLocaleString('zh-CN'))}</td>`}
    </tr>`).join('') || '<tr><td colspan="9"><div class="empty" style="height:16vh">这个周期没有在观察的号。</div></td></tr>';
  const medianHead = report.kind === 'day' ? '' : '<th class="n">浏览中位数</th>';
  return `<div class="h1">${reportName(report.kind)}</div><p class="lead">${esc(report.label)}（上海时间，结束时刻不算在内）。两种爆款都标出来。主页访问和链接点击是公开数据不可得。转化先不做。</p>
    <div class="grid g4">${tile('在线 / 失效', `${fmt(report.accountsOnline)} / ${fmt(report.accountsDead)}`, '失效含封禁、注销、查无此人')}${tile('发帖', fmt(report.posts), `原创 ${fmt(report.kinds.original)} · 引用 ${fmt(report.kinds.quote)} · 串推 ${fmt(report.kinds.self_reply)}`)}${tile('浏览', metricText(report.impressions), compareText(report))}${tile('涨粉', growthText(report.growth), `粉丝 ${metricText(report.followers)}`)}</div>
    ${sec(reportName(report.kind), `<span class="st-chip failed" title="浏览超过 20 万"><i>甲</i>爆款(>20万) ${fmt(report.viralAbsolute)}</span> <span class="st-chip awaiting_user" title="至少达到本号 28 天中位数的 5 倍，并且不少于 5000"><i>乙</i>爆款(相对中位数) ${fmt(report.viralRelative)}</span>`)}
    <div class="panel">${tabs}${button}
      <div class="tw"><table><thead><tr><th>账号</th><th>分组</th><th class="n">粉丝</th><th class="n">涨粉</th><th class="n">原创/引用/串推</th><th class="n">浏览</th><th class="n">互动率</th><th>最高曝光帖</th><th>爆款</th>${medianHead}</tr></thead><tbody>${body}</tbody></table></div>
      <p class="fine">${report.kind === 'day' ? '日报不列每帖浏览中位数。' : `每帖浏览中位数 ${report.median == null ? '未获取' : Number(report.median).toLocaleString('zh-CN')}。`}问题分析和调整措施留空，不自动编写。短剧周表用 export drama-weekly 追加到数据目录的 短剧周数据.xlsx，爆款列只算超过 20 万。</p>
    </div>`;
}
function watchChip(row) {
  const table = {
    ok: ['published', '✓', '正常'],
    pending: ['idle', '?', '待核验'],
    renamed: ['scheduled', '↻', '已改名'],
    not_found: ['failed', '✕', '查无此号'],
    suspended: ['failed', '✕', '已封禁'],
    dead: ['failed', '!', '已失效'],
    protected: ['awaiting_user', '!', '仅粉丝'],
    invalid_handle: ['failed', '!', '格式不对'],
    posts_error: ['awaiting_user', '!', '帖子未更新'],
    removed: ['off', '–', '已移出'],
  };
  const [cls, mark, label] = table[row.status] || ['idle', '?', row.status || '待核验'];
  return `<span class="st-chip ${cls}"><i>${mark}</i>${label}</span>`;
}
function vWatchlist() {
  const rows = S.watchlist || [];
  const active = rows.filter(row => row.enabled && row.status !== 'removed').length;
  const body = rows.map(row => `<tr>
      <td><b>@${esc(row.handle)}</b></td>
      <td>${row.list === 'benchmark' ? '对标' : '矩阵'}</td>
      <td>${esc(row.group) || '–'}</td>
      <td>${esc(row.display_name) || '–'}</td>
      <td><label class="swrow"><input class="switch" type="checkbox" data-enable="${esc(row.handle)}" ${row.enabled ? 'checked' : ''} ${row.status === 'removed' ? 'disabled' : ''}><span>${row.enabled ? '启用' : '停用'}</span></label></td>
      <td>${esc(row.note) || '–'}</td>
      <td>${watchChip(row)}</td>
      <td>${row.status === 'removed' ? '' : `<button class="btn" type="button" data-remove="${esc(row.handle)}">移出</button>`}</td>
    </tr>`).join('') || '<tr><td colspan="8"><div class="site-off empty" style="height:24vh">还没有观察账号。</div></td></tr>';
  return `<div class="h1">名单</div><p class="lead">矩阵号和对标号在同一张表里。数据库是唯一记录，改完会写回 CSV。</p>
    ${sec('观察名单', `${active} 个在用 · 矩阵每天 09:30 和 21:30，对标每天 10:00，上海时间`)}
    <div class="panel"><div class="tw"><table><thead><tr><th>账号</th><th>名单</th><th>分组</th><th>中文名</th><th>启用</th><th>备注</th><th>状态</th><th></th></tr></thead><tbody>${body}</tbody></table></div></div>
    ${sec('添加')}
    <div class="panel">
      <div class="grid2">
        <div><label class="lab" for="wl-handle">账号</label><input class="inp" id="wl-handle" placeholder="不带 @"></div>
        <div><label class="lab" for="wl-list">名单</label><input class="inp" id="wl-list" value="matrix" placeholder="matrix 或 benchmark"></div>
        <div><label class="lab" for="wl-group">分组</label><input class="inp" id="wl-group" placeholder="真人、短剧、对标-…"></div>
        <div><label class="lab" for="wl-name">中文名</label><input class="inp" id="wl-name"></div>
        <div><label class="lab" for="wl-note">备注</label><input class="inp" id="wl-note"></div>
      </div>
      <div class="btns"><button class="btn pri" type="button" id="wl-add">添加</button></div>
      <p class="fine">对标号最多 120 个。新号先标成待核验，这一页不会去核对。移出只改标记，历史还在。</p>
    </div>`;
}
async function postWatch(payload) {
  const response = await fetch('/api/watchlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || '没成功');
  return body;
}
function vSystem() {
  const tunnel = S.tunnel || {};
  const quota = S.quota || {};
  const base = tunnel.base ? esc(tunnel.base) : '还没有。在云端电脑上跑 ensure-server 之后，这里显示不含密钥的基址';
  const updated = tunnel.at ? `${when(tunnel.at)}（上海时间）` : '未获取';
  const runs = S.runs || [];
  const dead = S.dead || [];
  const conflicts = S.conflicts || [];
  const src = S.sources || {};
  const runRows = runs.map(run => `<div class="prow pl-row"><span class="st-chip ${run.status === 'ok' ? 'published' : run.status === 'partial' ? 'awaiting_user' : 'failed'}"><i>${esc((run.status || '?').slice(0, 1))}</i>${esc(run.status || '未获取')}</span><span>${esc(run.run_id)} · 调用 ${run.calls == null ? '未获取' : fmt(run.calls)} · 保留 ${run.posts_kept == null ? '未获取' : fmt(run.posts_kept)} · ${run.started_at ? when(run.started_at) : '未获取'}</span></div>`).join('') || '<div class="empty" style="height:12vh">还没有运行记录</div>';
  const deadRows = dead.map(account => `<div class="prow pl-row"><span class="st-chip failed"><i>!</i>${esc(account.status)}</span><span>@${esc(account.handle)} · ${esc(account.detail || account.list || '')}</span></div>`).join('') || '<div class="empty" style="height:8vh">没有失效账号</div>';
  const conflictRows = conflicts.map(name => `<div class="prow pl-row"><span class="st-chip awaiting_user"><i>!</i>冲突</span><span>${esc(name)}</span></div>`).join('') || '<div class="fine">没有冲突副本</div>';
  return `<div class="h1">系统</div><p class="lead">只读公开数据。不发帖，不点赞、关注、评论、转发或私信。</p>
    ${healthNotices(S.health || {})}
    <div class="grid g4">${tile('今日已用', quota.dayUsed == null ? '未获取' : fmt(quota.dayUsed), `上限 ${fmt(quota.dayCap)} · 留给其他任务 ${fmt(quota.reserve)}`)}${tile('今日剩余', metricText(quota.dayLeft), '来自 quota.json，没有文件就是未获取')}${tile('本分钟剩余', metricText(quota.minuteLeft), `上限 ${fmt(quota.minuteCap)}`)}${tile('失效账号', fmt(dead.length), '封禁、查无此人或已失效')}</div>
    ${sec('数据源', 'A 公开接口 · B 备用 CLI · C 缓存')}
    <div class="panel">
      <div class="prow pl-row"><span class="light ${src.A?.state || 'warn'}">${esc(src.A?.label || '数据源 A')}</span><span>公开接口。矩阵每天 09:30 和 21:30，对标每天 10:00，上海时间。</span></div>
      <div class="prow pl-row"><span class="light ${src.B?.state || 'warn'}">${esc(src.B?.label || '数据源 B')}</span><span>备用 CLI。只能手动，这一步没有接上。</span></div>
      <div class="prow pl-row"><span class="light ${src.C?.state || 'warn'}">${esc(src.C?.label || '数据源 C')}</span><span>矩阵超过 18 小时、对标超过 36 小时，来源显示为 C 缓存。</span></div>
    </div>
    ${sec('最近运行', `${runs.length} 条`)}
    <div class="panel">${runRows}</div>
    ${sec('失效账号', `${dead.length} 个`)}
    <div class="panel">${deadRows}</div>
    ${sec('冲突副本', conflicts.length ? `${conflicts.length} 份` : '没有')}
    <div class="panel">${conflictRows}</div>
    ${sec('数据提醒', '当前临时网址')}
    <div class="panel">
      <dl class="kv">
        <dt>隧道基址</dt><dd>${base}</dd>
        <dt>更新时间</dt><dd>${updated}</dd>
        <dt>主页访问</dt><dd>公开数据不可得</dd>
        <dt>链接点击</dt><dd>公开数据不可得</dd>
        <dt>转化</dt><dd>先不做，字段保留</dd>
        <dt>额度上限</dt><dd>每天 ${fmt(quota.dayCap)} 次，每分钟 ${fmt(quota.minuteCap)} 次，调用间隔 3 秒</dd>
      </dl>
      <p class="fine">快速隧道的主机名在重启后会变。新的带密钥链接写在数据目录的 public-url.txt，由值守的人私下发送，不发到群里。本页只显示不含密钥的基址。</p>
    </div>`;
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
async function load() {
  try {
    S = await api('/api/status');
    render();
  } catch (error) {
    if (!S) $('#app').innerHTML = `<div class="empty" style="height:60vh">连不上本服务（${esc(error.message)}）</div>`;
  }
}
document.addEventListener('click', async (event) => {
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
      toast('已按库里的数重算');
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
      await postWatch({ action: 'add', handle: $('#wl-handle').value, list: $('#wl-list').value, group: $('#wl-group').value, display_name: $('#wl-name').value, note: $('#wl-note').value });
      toast('已添加');
      await load();
    } catch (error) { toast(error.message); }
    finally { if (event.target.isConnected) event.target.disabled = false; }
    return;
  }
  const remove = event.target.closest('[data-remove]');
  if (remove) {
    if (!confirm(`把 @${remove.dataset.remove} 移出名单？历史还在，只是标成已移出。`)) return;
    try { await postWatch({ action: 'remove', handle: remove.dataset.remove, confirm: true }); toast('已移出'); await load(); }
    catch (error) { toast(error.message); }
  }
});
document.addEventListener('change', async (event) => {
  const input = event.target;
  if (!input.matches?.('[data-enable]')) return;
  input.disabled = true;
  try { await postWatch({ action: 'enable', handle: input.dataset.enable, enabled: input.checked }); await load(); }
  catch (error) { toast(error.message); input.checked = !input.checked; input.disabled = false; }
});
addEventListener('hashchange', () => { if (S) { render(); scrollTo(0, 0); } });
addEventListener('resize', () => after());
load();
setInterval(() => { if (!document.hidden && S) load(); }, 60000);
