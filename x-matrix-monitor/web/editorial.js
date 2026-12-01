// 从麦田 editorial.js 复制矩阵表和粉丝走势。列按监控页：没有主页访问、链接点击，也不切换环境。
(() => {
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sec = (title, note = '') => `<div class="sec"><h2>${esc(title)}</h2><span class="note">${note}</span></div>`;
  function num(value, suffix = '') {
    if (value == null) return '<span style="color:var(--t3)">未获取</span>';
    return `${esc(Number(value).toLocaleString('zh-CN'))}${suffix}`;
  }
  function delta(value) {
    if (value == null) return num(null);
    return esc((value > 0 ? '+' : '') + Number(value).toLocaleString('zh-CN'));
  }
  function stamp(value) {
    const time = Date.parse(value || '');
    if (!Number.isFinite(time)) return '<span style="color:var(--t3)">未获取</span>';
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(time));
    const pick = (type) => parts.find(item => item.type === type).value;
    return esc(`${Number(pick('month'))}/${Number(pick('day'))} ${pick('hour')}:${pick('minute')}`);
  }
  function sourceChip(source, stale) {
    if (source === 'legacy') return '<span class="st-chip idle"><i>历</i>历史导入</span>';
    if (stale) return '<span class="st-chip awaiting_user"><i>C</i>缓存</span>';
    if (source === 'A') return '<span class="st-chip published"><i>A</i>公开接口</span>';
    if (source === 'B') return '<span class="st-chip scheduled"><i>B</i>备用 CLI</span>';
    return '<span class="st-chip idle"><i>–</i>未获取</span>';
  }
  function marked(value, row, suffix = '') {
    const body = value == null ? '<span style="color:var(--t3)">未获取</span>' : `${esc(Number(value).toLocaleString('zh-CN'))}${suffix}`;
    const src = typeof sourceText === 'function' ? sourceText(row.source, row.stale) : '';
    const time = row.dataTime ? when(row.dataTime) : '';
    return `${body}<div class="fine">${esc(src)}${time ? ` · ${time}` : ''}</div>`;
  }
  function viralCell(row) {
    const chips = viralChips({ absolute: row.viralAbsolute > 0, relative: row.viralRelative > 0 });
    const counts = `${row.viralAbsolute ? `甲 ${row.viralAbsolute}` : ''}${row.viralAbsolute && row.viralRelative ? ' · ' : ''}${row.viralRelative ? `乙 ${row.viralRelative}` : ''}`;
    return chips ? `${chips}<div class="fine">${counts}</div>` : '<span style="color:var(--t3)">–</span>';
  }
  function matrix(O) {
    const rows = O.matrix || [];
    if (!rows.length) {
      return `<div class="h1">矩阵</div><p class="lead">账号对照只读已经入库的公开快照。</p>
        <div class="panel"><div class="site-off empty" style="height:36vh">还没有观察账号。粉丝、发帖和浏览都空着，不会用 0 填上。</div></div>`;
    }
    const body = rows.map(row => `<tr><td><a href="#/posts/${encodeURIComponent(row.identity)}"><b>@${esc(row.identity)}</b></a>${row.displayName ? `<div class="fine">${esc(row.displayName)}</div>` : ''}</td><td>${esc(row.group) || '<span style="color:var(--t3)">未分组</span>'}</td><td>${row.note ? esc(row.note) : '<span style="color:var(--t3)">未填写</span>'}</td><td class="n">${marked(row.followers, row)}</td><td class="n">${row.growth7 == null ? marked(null, row) : `${delta(row.growth7)}<div class="fine">${esc(sourceText(row.source, row.stale))} · ${when(row.dataTime)}</div>`}</td><td class="n">${marked(row.posts7, row)}</td><td class="n">${marked(row.impressions7, row)}</td><td class="n">${marked(row.engagementRate, row, row.engagementRate == null ? '' : '%')}</td><td>${viralCell(row)}</td><td>${sourceChip(row.source, row.stale)}</td><td>${stamp(row.dataTime || row.lastSuccess)}</td><td>${row.gap ? esc(row.gap) : '<span style="color:var(--t3)">–</span>'}</td></tr>`).join('');
    return `<div class="h1">矩阵</div><p class="lead">空着的指标是未获取，不会用 0 填上。点账号看帖子明细。主页访问和链接点击不在这张表里。</p>
      ${sec('账号对照', `${rows.length} 个号 · 只读已有快照`)}
      <div class="panel"><div class="tw"><table><thead><tr><th>账号</th><th>分组</th><th>人设备注</th><th class="n">粉丝</th><th class="n">近 7 天涨粉</th><th class="n">近 7 天发帖</th><th class="n">近 7 天浏览</th><th class="n">互动率</th><th>爆款</th><th>来源</th><th>数据时间</th><th>缺口</th></tr></thead><tbody>${body}</tbody></table></div></div>
      ${sec('粉丝走势', '各号已有快照，至少两次才画线')}
      <div class="panel"><div class="chartbox" id="c-matrix"></div></div>`;
  }
  function drawMatrix(O) {
    const el = document.querySelector('#c-matrix');
    if (!el) return;
    const colors = ['#0071e3', '#1f9d4c', '#0a66d1', '#c76a00', '#d70015', '#00a1d6', '#ff2442'];
    const series = (O.matrix || []).map(row => ({
      name: row.displayName || `@${row.identity}`,
      pts: (row.series || []).map(point => [Date.parse(point.at), point.followers]).filter(point => Number.isFinite(point[0]) && point[1] != null),
    })).filter(row => row.pts.length >= 2);
    const width = el.clientWidth, height = el.clientHeight || 260;
    const points = series.flatMap(row => row.pts);
    const span = points.length ? Math.max(...points.map(point => point[0])) - Math.min(...points.map(point => point[0])) : 0;
    if (!series.length || width < 60 || span < 3600e3) {
      el.innerHTML = '<div class="empty">采样还不够。一个号至少有两次粉丝记录，并且隔了几小时，这里才会画出对比。</div>';
      return;
    }
    const left = 52, right = 88, top = 14, bottom = 22;
    const x0 = Math.min(...points.map(point => point[0])), x1 = Math.max(...points.map(point => point[0]));
    const peak = Math.max(...points.map(point => point[1]), 1);
    const step = Math.pow(10, Math.floor(Math.log10(peak)));
    const unit = peak / step;
    const scale = (unit <= 1 ? 1 : unit <= 1.5 ? 1.5 : unit <= 2 ? 2 : unit <= 3 ? 3 : unit <= 4 ? 4 : unit <= 5 ? 5 : unit <= 7.5 ? 7.5 : 10) * step;
    const X = time => left + (time - x0) / (x1 - x0) * (width - left - right);
    const Y = value => top + (height - top - bottom) - value / scale * (height - top - bottom);
    let svg = `<svg width="${width}" height="${height}">`;
    for (const tick of [0, scale / 2, scale]) svg += `<line x1="${left}" x2="${width - right}" y1="${Y(tick)}" y2="${Y(tick)}" stroke="rgba(0,0,0,.07)"/><text x="${left - 6}" y="${Y(tick) + 4}" text-anchor="end">${tick >= 10000 ? tick / 10000 + '万' : Math.round(tick)}</text>`;
    series.forEach((row, index) => {
      const color = colors[index % colors.length];
      const last = row.pts[row.pts.length - 1];
      svg += `<polyline points="${row.pts.map(point => `${X(point[0]).toFixed(1)},${Y(point[1]).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${X(last[0]).toFixed(1)}" cy="${Y(last[1]).toFixed(1)}" r="4" fill="${color}" stroke="#fff" stroke-width="2"/><text x="${(X(last[0]) + 8).toFixed(1)}" y="${(Y(last[1]) + 4).toFixed(1)}" style="fill:var(--t2)">${esc(row.name)}</text>`;
    });
    el.innerHTML = svg + '</svg>';
  }
  window.Editorial = { matrix, drawMatrix };
})();
