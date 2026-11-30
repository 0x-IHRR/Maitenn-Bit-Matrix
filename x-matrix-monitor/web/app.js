// 页面框架沿用麦田的 render / load。四个视图在这一步都是空的，只读，不提交。
let S = null;
let after = () => {};
const tile = (lab, val, sub = '') => `<div class="panel tile"><div class="lab">${lab}</div><div class="val">${val}</div><div class="dl">${sub}</div></div>`;
const sec = (title, note = '') => `<div class="sec"><h2>${title}</h2><span class="note">${note}</span></div>`;

function vMatrix() {
  after = () => Editorial.drawMatrix(S);
  return Editorial.matrix(S);
}
function vTraffic() {
  return `<div class="h1">流量</div><p class="lead">日报、周报、月报还没生成。这一步只把页面放出来，不拉数，也不重算。</p>
    <div class="grid g4">${tile('发帖', '–', '尚无数据')}${tile('浏览', '–', '尚无数据')}${tile('互动', '–', '尚无数据')}${tile('涨粉', '–', '尚无数据')}</div>
    ${sec('复盘', '日 / 周 / 月')}
    <div class="panel">
      <div class="ctabs"><button class="ct" type="button">日</button><button class="ct on" type="button">周</button><button class="ct" type="button">月</button></div>
      <div class="btns"><button class="btn pri" type="button" disabled>生成</button></div>
      <div class="site-off empty" style="height:24vh">还没有复盘。生成留到后面的步骤，现在不会拉数。</div>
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
  const base = tunnel.base ? esc(tunnel.base) : '还没有。在云端电脑上跑 ensure-server 之后，这里显示不含密钥的基址';
  const updated = tunnel.at ? `${when(tunnel.at)}（上海时间）` : '–';
  return `<div class="h1">系统</div><p class="lead">只读公开数据。不发帖，不点赞、关注、评论、转发或私信。</p>
    ${healthNotices(S.health || {})}
    <div class="grid g4">${tile('数据源 A', '未运行', '公开接口')}${tile('数据源 B', '未启用', '备用 CLI，只能手动')}${tile('数据源 C', '无缓存', '没有新数据时显示上次结果')}${tile('额度', '–', '拉数从下一步开始')}</div>
    ${sec('数据源', 'A 公开接口 · B 备用 CLI · C 缓存')}
    <div class="panel">
      <div class="prow pl-row"><span class="st-chip idle"><i>A</i>未运行</span><span>公开接口。这一步不拉数。</span></div>
      <div class="prow pl-row"><span class="st-chip idle"><i>B</i>未启用</span><span>备用 CLI。只能手动，这一步没有接上。</span></div>
      <div class="prow pl-row"><span class="st-chip idle"><i>C</i>无缓存</span><span>没有成功数据时显示最近一次缓存。现在还没有。</span></div>
    </div>
    ${sec('数据提醒', '当前临时网址')}
    <div class="panel">
      <dl class="kv">
        <dt>隧道基址</dt><dd>${base}</dd>
        <dt>更新时间</dt><dd>${updated}</dd>
        <dt>主页访问</dt><dd>公开数据不可得</dd>
        <dt>链接点击</dt><dd>公开数据不可得</dd>
        <dt>转化</dt><dd>先不做，字段保留</dd>
      </dl>
      <p class="fine">快速隧道的主机名在重启后会变。新的带密钥链接写在数据目录的 public-url.txt，由值守的人私下发送，不发到群里。本页只显示不含密钥的基址。</p>
    </div>
    ${sec('最近运行', '还没有拉数')}
    <div class="panel"><div class="empty" style="height:16vh">还没有运行记录</div></div>`;
}

function render() {
  const hash = location.hash || '#/matrix';
  const key = hash.slice(2).split('/')[0] || 'matrix';
  const views = { matrix: vMatrix, traffic: vTraffic, watchlist: vWatchlist, system: vSystem };
  const view = views[key] || vMatrix;
  after = () => {};
  $('#app').innerHTML = topbar(S, views[key] ? key : 'matrix') + view();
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
