// 矩阵总览、汇总行、周期切换、时段热力矩阵、异常标签与纯 SVG 决策图（含滚动中位基线）。
(() => {
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sec = (title, note = '') => `<div class="sec"><h2>${esc(title)}</h2><span class="note">${note}</span></div>`;
  const tile = (lab, val, sub = '', cls = '') => `<div class="panel tile ${cls}"><div class="lab">${lab}</div><div class="val">${val}</div>${sub ? `<div class="dl">${sub}</div>` : ''}</div>`;
  function num(value, suffix = '') {
    if (value == null) return '<span style="color:var(--t3)">未获取</span>';
    return `${esc(Number(value).toLocaleString('zh-CN'))}${suffix}`;
  }
  function shortNum(value) {
    if (value == null) return '0';
    const n = Number(value);
    if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(Math.round(n));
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
  function dayShort(value) {
    const time = Date.parse(value || '');
    if (!Number.isFinite(time)) return '';
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).formatToParts(new Date(time));
    const pick = (type) => parts.find(item => item.type === type).value;
    return `${Number(pick('month'))}/${Number(pick('day'))}`;
  }
  function marked(value, row, suffix = '') {
    const body = value == null ? '<span style="color:var(--t3)">未获取</span>' : `${esc(Number(value).toLocaleString('zh-CN'))}${suffix}`;
    const time = row.dataTime ? when(row.dataTime) : '';
    return time ? `${body}<div class="fine">${time}</div>` : body;
  }
  function viralCell(row) {
    return viralChips({ absolute: row.viralAbsolute, relative: row.viralRelative });
  }
  function groupPill(group, list = 'matrix') {
    const label = group || '未分组';
    let cls = 'grp-other';
    if (list === 'benchmark' || String(label).includes('对标')) cls = 'grp-bench';
    else if (String(label).includes('短剧')) cls = 'grp-drama';
    else if (String(label).includes('真人')) cls = 'grp-human';
    return `<span class="grp-pill ${cls}">${esc(label)}</span>`;
  }
  function anomalyChips(anomalies = [], gap = '') {
    const parts = [];
    for (const item of anomalies || []) {
      const cls = item.level === 'bad' ? 'failed' : 'awaiting_user';
      const lines = Array.isArray(item.reasons) && item.reasons.length ? item.reasons : (item.detail ? [item.detail] : []);
      const clues = Array.isArray(item.clues) ? item.clues : [];
      const level = item.level === 'bad' ? 'bad' : 'warn';
      parts.push(`<span class="st-chip ${cls} anom-chip" tabindex="0" data-tip-title="${esc(item.label)}" data-tip-level="${level}" data-tip-lines="${esc(JSON.stringify(lines))}"${clues.length ? ` data-tip-clues="${esc(JSON.stringify(clues))}"` : ''}><i>!</i>${esc(item.label)}</span>`);
    }
    if (gap) {
      const isWarming = gap === '养号中';
      const gapLines = gap === '本次未取全'
        ? ['单轮拉取已达翻页上限，仍有更早帖子未进入本轮统计']
        : (isWarming ? ['账号处于养号阶段，持续只读监控数据，随时可在名单页切回运营中'] : [gap]);
      const gapCls = isWarming ? 'scheduled' : 'idle';
      parts.push(`<span class="st-chip ${gapCls} anom-chip" tabindex="0" data-tip-title="${esc(gap)}" data-tip-level="idle" data-tip-lines="${esc(JSON.stringify(gapLines))}">${esc(gap)}</span>`);
    }
    if (!parts.length) return '<span style="color:var(--t3)">–</span>';
    return `<div class="anom-wrap">${parts.join('')}</div>`;
  }
  function accountTitle(row) {
    return row.displayName || `@${row.identity}`;
  }
  function renderBriefing(briefing) {
    if (!briefing) return '';
    const listHtml = (items) => `<ul>${items.map(text => `<li>${esc(text)}</li>`).join('')}</ul>`;
    const cols = [
      briefing.doMore?.length ? `<div class="briefing-box more"><b>建议增加</b>${listHtml(briefing.doMore)}</div>` : '',
      briefing.doLess?.length ? `<div class="briefing-box less"><b>建议减少</b>${listHtml(briefing.doLess)}</div>` : '',
      briefing.watch?.length ? `<div class="briefing-box watch"><b>重点观察</b>${listHtml(briefing.watch)}</div>` : '',
    ].filter(Boolean).join('');
    const updatedTag = briefing.updatedAt ? `更新于 ${when(briefing.updatedAt)}` : (briefing.date ? `更新于 ${briefing.date}` : '');
    const winTag = briefing.dataWindow || '近 7 天 + 近 30 天基线';
    const tags = [
      updatedTag ? `<span class="b-tag time">${esc(updatedTag)}</span>` : '',
      `<span class="b-tag win">${esc(winTag)}</span>`,
      `<span class="b-tag ai">AI 建议仅供参考</span>`,
    ].filter(Boolean).join('');
    return `<div class="panel briefing-card">
      <div class="briefing-head"><h3>明日运营建议</h3><div class="briefing-tags">${tags}</div></div>
      ${briefing.headline ? `<div style="font-size:13.5px;color:var(--t1);line-height:1.55">${esc(briefing.headline)}</div>` : ''}
      ${cols ? `<div class="briefing-cols">${cols}</div>` : ''}
    </div>`;
  }
  function renderTimeSlotMatrix(slotData) {
    if (!slotData || (!slotData.weekday?.length && !slotData.weekend?.length)) {
      return '<div class="empty" style="height:120px">暂无时段样本</div>';
    }
    const headers = (slotData.weekday || []).map(item => `<div class="slot-hdr">${esc(item.label.replace(' ', '<br>'))}</div>`).join('').replaceAll('&lt;br&gt;', '<br>');
    const allMedians = [...(slotData.weekday || []), ...(slotData.weekend || [])]
      .map(item => item.medianViews)
      .filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0);
    const maxMed = Math.max(...allMedians, 1);
    const best = slotData.bestSlot;
    const renderRow = (dayType, rows) => {
      const cells = rows.map(item => {
        if (!item.posts || item.medianViews == null) {
          return `<div class="slot-cell" style="background:rgba(0,0,0,.02);color:var(--t3)"><div class="sv">–</div><div class="sp">${item.posts ? `${item.posts}帖` : ''}</div></div>`;
        }
        const ratio = Math.min(1, Math.log10(item.medianViews + 10) / Math.log10(maxMed + 10));
        const alpha = (0.09 + ratio * 0.34).toFixed(2);
        const textColor = ratio > 0.72 ? '#1e3a8a' : '#1d1d1f';
        const isBest = best && best.dayType === dayType && best.key === item.key;
        const tip = `${dayType} ${item.label} · 浏览中位数 ${item.medianViews.toLocaleString('zh-CN')} · ${item.posts} 帖${item.avgRate == null ? '' : ` · 均互动 ${item.avgRate}%`}`;
        return `<div class="slot-cell ${isBest ? 'best' : ''}" style="background:rgba(79,70,229,${alpha});color:${textColor}" title="${esc(tip)}">
          <div class="sv">${esc(shortNum(item.medianViews))}</div>
          <div class="sp">${item.posts}帖${isBest ? ' ★' : ''}</div>
        </div>`;
      }).join('');
      return `<div class="slot-rowlab">${esc(dayType)}</div>${cells}`;
    };
    const bestLine = best ? `<div class="fine" style="margin-top:10px">当前最佳时段：<b>${esc(best.dayType)} ${esc(best.label)}</b>（中位浏览 ${esc(best.medianViews.toLocaleString('zh-CN'))} · ${best.posts} 帖）</div>` : '';
    return `<div class="slot-grid"><div></div>${headers}${renderRow('工作日', slotData.weekday || [])}${renderRow('周末', slotData.weekend || [])}</div>${bestLine}`;
  }
  function renderHourlyHeatmap(hourData) {
    if (!hourData || (!hourData.weekday?.length && !hourData.weekend?.length)) {
      return '<div class="empty" style="height:120px">暂无时段样本</div>';
    }
    const headers = (hourData.weekday || []).map(item => `<div class="hour-hdr">${esc(item.label)}</div>`).join('');
    const allMedians = [...(hourData.weekday || []), ...(hourData.weekend || [])]
      .map(item => item.medianViews)
      .filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0);
    const maxMed = Math.max(...allMedians, 1);
    const best = hourData.bestHour;
    const renderRow = (dayType, rows) => {
      const cells = rows.map(item => {
        if (!item.posts || item.medianViews == null) {
          return `<div class="hour-cell" style="background:rgba(0,0,0,.02);color:var(--t3)"><div class="sv">–</div></div>`;
        }
        const ratio = Math.min(1, Math.log10(item.medianViews + 10) / Math.log10(maxMed + 10));
        const alpha = (0.08 + ratio * 0.68).toFixed(2);
        const textColor = ratio > 0.62 ? '#fff' : '#7f1d1d';
        const isBest = best && best.dayType === dayType && best.hour === item.hour;
        const tip = `${dayType} ${item.label}:00–${item.label}:59（上海时间）· 中位浏览 ${item.medianViews.toLocaleString('zh-CN')} · ${item.posts} 帖${item.avgRate == null ? '' : ` · 均互动 ${item.avgRate}%`}`;
        return `<div class="hour-cell ${isBest ? 'best' : ''}" style="background:rgba(220,38,38,${alpha});color:${textColor}" title="${esc(tip)}">
          <div class="sv">${esc(shortNum(item.medianViews))}</div>
          <div class="sp">${item.posts}${isBest ? '★' : ''}</div>
        </div>`;
      }).join('');
      return `<div class="slot-rowlab">${esc(dayType)}</div>${cells}`;
    };
    const bestLine = best ? `<div class="fine" style="margin-top:10px">最热时段（上海时间）：<b>${esc(best.dayType)} ${esc(best.label)}:00</b>（中位浏览 ${esc(best.medianViews.toLocaleString('zh-CN'))} · ${best.posts} 帖）</div>` : '';
    return `<div class="hour-wrap"><div class="hour-grid"><div></div>${headers}${renderRow('工作日', hourData.weekday || [])}${renderRow('周末', hourData.weekend || [])}</div></div>${bestLine}`;
  }
  function permilleText(value) {
    if (value == null) return '<span style="color:var(--t3)">未获取</span>';
    const cls = Number(value) >= 10 ? ' class="bm-hi"' : '';
    return `<span${cls}>${esc(Number(value).toFixed(2))}‰</span>`;
  }
  function viewOf(O, range = '7d') {
    if (O.matrixViews && O.matrixViews[range]) return O.matrixViews[range];
    const rows = (O.matrix || []).map(row => ({
      ...row,
      growth: row.growth ?? row.growth7 ?? null,
      posts: row.posts ?? row.posts7 ?? null,
      impressions: row.impressions ?? row.impressions7 ?? null,
      anomalies: row.anomalies || [],
    }));
    return {
      range,
      label: range === '1d' ? '当天' : range === '30d' ? '近 30 天' : '近 7 天',
      rows,
      summary: {
        accounts: rows.length,
        followers: rows.some(r => r.followers != null) ? rows.reduce((s, r) => s + (r.followers || 0), 0) : null,
        growth: rows.some(r => r.growth != null) ? rows.reduce((s, r) => s + (r.growth || 0), 0) : null,
        posts: rows.some(r => r.posts != null) ? rows.reduce((s, r) => s + (r.posts || 0), 0) : null,
        impressions: rows.some(r => r.impressions != null) ? rows.reduce((s, r) => s + (r.impressions || 0), 0) : null,
        engagementRate: null,
        deepShare: null,
        viralAbsolute: rows.reduce((s, r) => s + (r.viralAbsolute || 0), 0),
        viralRelative: rows.reduce((s, r) => s + (r.viralRelative || 0), 0),
        anomalyCount: rows.filter(r => (r.anomalies || []).length).length,
        groups: [],
      },
      trend: [],
      timeSlots: null,
    };
  }
  const ALGO_WEIGHT_LINES = [
    '作者回复评论 (+75)：发帖后 30 分钟内跟进回复最能拉高推荐权',
    '用户评论 (+13.5 ~ +27)：强互动信号，权重远高于点赞',
    '转发 / 引用 (+20)：推动帖子进入二次推荐池扩散',
    '收藏 (+10)：垂类干货盯紧「藏‰」，≥ 10‰ 属于优质留存',
    '点赞 (+0.5)：基础反馈，单靠点赞很难撬动大流量',
    '风险红线：正文直贴外链易降权；断更 ≥ 3 天后单日连发 ≥ 6 帖易触发风控',
  ];
  function momBadge(pct, prevLabel, deltaVal, prevVal, compact = false) {
    if (pct != null && Number.isFinite(pct)) {
      const cls = pct > 0 ? 'up' : (pct < 0 ? 'down' : 'flat');
      const arrow = pct > 0 ? '↑ ' : (pct < 0 ? '↓ ' : '');
      const sign = pct > 0 ? '+' : '';
      const dStr = deltaVal == null ? '' : `${deltaVal > 0 ? '+' : ''}${Number(deltaVal).toLocaleString('zh-CN')}`;
      const tip = `较${prevLabel}（基线 ${Number(prevVal || 0).toLocaleString('zh-CN')}）变化 ${dStr}（${sign}${pct}%）`;
      const numTxt = pct >= 999 ? `${((pct + 100) / 100).toFixed(1)}x` : `${sign}${pct}%`;
      const txt = compact ? `${arrow}${numTxt}` : `较${prevLabel} ${arrow}${numTxt}`;
      return `<span class="mom ${cls}" data-tip="${esc(tip)}">${txt}</span>`;
    }
    if (!compact && deltaVal != null && deltaVal > 0) {
      return `<span class="mom flat" data-tip="上一周期（${esc(prevLabel)}）暂无基线数据">较${esc(prevLabel)} 新起量</span>`;
    }
    return '';
  }
  function buildAccountTable(listRows, sum, { showHandle, label }) {
    const idHead = showHandle ? '<th>账号 ID</th>' : '';
    const viralChip = viralChips({ absolute: sum.viralAbsolute, relative: sum.viralRelative });
    const body = listRows.map(row => {
      const impMom = row.mom ? momBadge(row.mom.impressionsPct, row.mom.prevLabel, row.mom.impressionsDelta, row.mom.prevImpressions, true) : '';
      return `<tr>
      <td><a href="#/posts/${encodeURIComponent(row.identity)}"><b>${esc(accountTitle(row))}</b></a></td>
      ${showHandle ? `<td class="fine">@${esc(row.identity)}</td>` : ''}
      <td>${groupPill(row.group, row.list)}</td>
      <td>${row.note ? esc(row.note) : '<span style="color:var(--t3)">未填写</span>'}</td>
      <td class="n">${marked(row.followers, row)}</td>
      <td class="n">${row.growth == null ? marked(null, row) : `${delta(row.growth)}${row.dataTime ? `<div class="fine">${when(row.dataTime)}</div>` : ''}`}</td>
      <td class="n">${marked(row.posts, row)}</td>
      <td class="n">${marked(row.impressions, row)}${impMom ? `<div style="margin-top:3px">${impMom}</div>` : ''}</td>
      <td class="n">${marked(row.engagementRate, row, row.engagementRate == null ? '' : '%')}</td>
      <td class="n">${permilleText(row.bookmarkPermille)}</td>
      <td class="n">${num(row.deepShare, '%')}</td>
      <td class="n">${row.hashtagRate == null ? '<span style="color:var(--t3)">–</span>' : `${row.hashtagRate}%`}</td>
      <td>${viralCell(row)}</td>
      <td>${stamp(row.dataTime || row.lastSuccess)}</td>
      <td>${anomalyChips(row.anomalies, row.gap)}</td>
    </tr>`;
    }).join('');
    const sumMom = sum.mom ? momBadge(sum.mom.impressionsPct, sum.mom.prevLabel, sum.mom.impressionsDelta, sum.mom.prevImpressions, true) : '';
    const foot = `<tfoot><tr style="font-weight:600;background:rgba(0,0,0,.025)">
      <td>合计</td>
      ${showHandle ? '<td></td>' : ''}
      <td>${listRows.length} 个号</td>
      <td></td>
      <td class="n">${num(sum.followers)}</td>
      <td class="n">${delta(sum.growth)}</td>
      <td class="n">${num(sum.posts)}</td>
      <td class="n">${num(sum.impressions)}${sumMom ? `<div style="margin-top:3px">${sumMom}</div>` : ''}</td>
      <td class="n">${num(sum.engagementRate, '%')}</td>
      <td class="n">${permilleText(sum.bookmarkPermille)}</td>
      <td class="n">${num(sum.deepShare, '%')}</td>
      <td></td>
      <td>${viralChip}</td>
      <td></td>
      <td>${sum.anomalyCount ? `<span class="st-chip awaiting_user">${sum.anomalyCount} 项提醒</span>` : ''}</td>
    </tr></tfoot>`;
    return `<div class="tw"><table><thead><tr><th>账号</th>${idHead}<th>分组</th><th>人设备注</th><th class="n">粉丝</th><th class="n">${label}涨粉</th><th class="n">${label}发帖</th><th class="n">${label}浏览</th><th class="n">互动率</th><th class="n">藏‰</th><th class="n">深互动</th><th class="n">#标签</th><th>爆款</th><th>数据时间</th><th>状态/异常</th></tr></thead><tbody>${body}</tbody>${foot}</table></div>`;
  }
  function matrix(O, opts = {}) {
    const range = opts.range || '7d';
    const showHandle = opts.showHandle === true;
    const slotLang = opts.slotLang || 'all';
    const slotMode = opts.slotMode || '24h';
    const slotRange = opts.slotRange === '7d' ? '7d' : '30d';
    const benchOpen = opts.benchOpen === true;
    const view = viewOf(O, range);
    const allRows = view.rows || [];
    if (!allRows.length) {
      return `<div class="panel"><div class="site-off empty" style="height:36vh">还没有观察账号。</div></div>`;
    }
    const myRows = allRows.filter(r => r.list !== 'benchmark');
    const benchRows = allRows.filter(r => r.list === 'benchmark');
    const label = view.label || '近 7 天';
    const sum = view.summary || {};
    const benchSum = view.benchmarkSummary || {};
    const algoPill = `<span class="st-chip scheduled anom-chip algo-pill" tabindex="0" data-tip-title="X 推荐算法参考权重" data-tip-badge="参考分值" data-tip-level="idle" data-tip-lines="${esc(JSON.stringify(ALGO_WEIGHT_LINES))}"><i>i</i>算法权重参考</span>`;
    const briefingHtml = renderBriefing(O.briefing);
    const tabs = `<div class="ctabs" style="margin:0">${[['1d', '当天'], ['7d', '近 7 天'], ['30d', '近 30 天']].map(([key, text]) => `<button class="ct ${range === key ? 'on' : ''}" type="button" data-matrix-range="${key}">${text}</button>`).join('')}</div>`;
    const idToggle = `<label class="swrow" style="gap:6px;margin:0"><input class="switch" type="checkbox" id="toggle-handle-id" ${showHandle ? 'checked' : ''}><span>显示账号 ID</span></label>`;
    const controls = `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:14px">${tabs}<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">${algoPill}${idToggle}</div></div>`;
    const rateSub = [
      sum.engagementRate == null ? '' : `互动 ${esc(sum.engagementRate)}%`,
      sum.bookmarkPermille == null ? '' : `藏 ${esc(Number(sum.bookmarkPermille).toFixed(2))}‰`,
      sum.deepShare == null ? '' : `深互 ${esc(sum.deepShare)}%`,
    ].filter(Boolean).join(' · ');
    const viralChip = viralChips({ absolute: sum.viralAbsolute, relative: sum.viralRelative });
    const postMom = sum.mom ? momBadge(sum.mom.postsPct, sum.mom.prevLabel, sum.mom.postsDelta, sum.mom.prevPosts) : '';
    const impMom = sum.mom ? momBadge(sum.mom.impressionsPct, sum.mom.prevLabel, sum.mom.impressionsDelta, sum.mom.prevImpressions) : '';
    const impSub = [impMom, rateSub, viralChip].filter(Boolean).join(' · ');
    const anomSub = sum.anomalyCount ? `${myRows.length} 个号 · ${sum.anomalyCount} 个异常提醒` : `${myRows.length} 个账号`;
    const cards = `<div class="grid g4">${tile('总粉丝', num(sum.followers), anomSub, 'accent-blue')}${tile(`${label}涨粉`, delta(sum.growth), '', 'accent-green')}${tile(`${label}发帖`, num(sum.posts), postMom, 'accent-indigo')}${tile(`${label}浏览`, num(sum.impressions), impSub, 'accent-amber')}</div>`;

    const myTablePanel = myRows.length
      ? `<div class="panel">${buildAccountTable(myRows, sum, { showHandle, label })}</div>`
      : '<div class="panel"><div class="empty" style="height:16vh">还没有观察账号。</div></div>';

    // 发帖时段热力图周期独立于顶部大盘切换，矩阵主盘只看矩阵账号，对标热力图严格封在对标盒子内
    const slotView = O.matrixViews?.[slotRange] || O.matrixViews?.['30d'] || view;
    const slotLabel = slotRange === '7d' ? '近 7 天' : '近 30 天';
    const slotRangeTabs = `<div class="ctabs">${[['30d', '近 30 天 (推荐)'], ['7d', '近 7 天']].map(([k, t]) => `<button class="ct ${slotRange === k ? 'on' : ''}" type="button" data-slot-range="${k}">${t}</button>`).join('')}</div>`;
    const slotLangTabs = `<div class="ctabs">${[['all', '全语种'], ['zh', '中文'], ['en', '英文']].map(([k, t]) => `<button class="ct ${slotLang === k ? 'on' : ''}" type="button" data-slot-lang="${k}">${t}</button>`).join('')}</div>`;
    const slotModeTabs = `<div class="ctabs">${[['24h', '24 小时红热力'], ['6s', '6 档时段']].map(([k, t]) => `<button class="ct ${slotMode === k ? 'on' : ''}" type="button" data-slot-mode="${k}">${t}</button>`).join('')}</div>`;
    const matrixSlotNode = slotView.timeAnalysis?.matrix?.[slotLang] || null;
    const slotBody = matrixSlotNode
      ? (slotMode === '24h' ? renderHourlyHeatmap(matrixSlotNode.hours24) : renderTimeSlotMatrix(matrixSlotNode.slots6))
      : renderTimeSlotMatrix(slotView.timeSlots?.matrix);
    const slotPanel = (slotView.timeAnalysis || slotView.timeSlots) ? `${sec('发帖时段热力图', `独立周期 ${slotLabel} · 浏览中位数（越红越高）`)}<div class="panel"><div class="slot-bar">${slotRangeTabs}${slotLangTabs}${slotModeTabs}</div>${slotBody}</div>` : '';

    const benchSlotNode = slotView.timeAnalysis?.benchmark?.[slotLang] || null;
    const benchHeatHtml = benchSlotNode
      ? `<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)"><div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px"><b style="font-size:14px">参考对标发帖时段热力（${slotLabel}）</b><span class="fine" style="margin:0">仅统计对标号，独立于主盘</span></div>${slotMode === '24h' ? renderHourlyHeatmap(benchSlotNode.hours24) : renderTimeSlotMatrix(benchSlotNode.slots6)}</div>`
      : '';
    const benchStats = [
      `浏览 ${benchSum.impressions == null ? '未获取' : Number(benchSum.impressions).toLocaleString('zh-CN')}`,
      `发帖 ${benchSum.posts == null ? '未获取' : benchSum.posts}`,
      benchSum.engagementRate == null ? '' : `互动 ${benchSum.engagementRate}%`,
      benchSum.bookmarkPermille == null ? '' : `藏 ${Number(benchSum.bookmarkPermille).toFixed(2)}‰`,
    ].filter(Boolean).map(s => `<span>${esc(s)}</span>`).join('');
    const benchPanel = benchRows.length ? `<details class="panel bench-fold" id="bench-fold" ${benchOpen ? 'open' : ''}>
      <summary>
        <div class="bench-fold-head">
          <h3>参考对标（独立分析盒 · ${benchRows.length} 个号）</h3>
          <div class="bench-fold-stats">${benchStats}</div>
        </div>
      </summary>
      <div class="bench-fold-body">
        ${buildAccountTable(benchRows, benchSum, { showHandle, label })}
        ${benchHeatHtml}
      </div>
    </details>` : '';

    const pausedRows = O.pausedAccounts || [];
    const pausedPanel = pausedRows.length ? `<details class="panel bench-fold" id="paused-fold">
      <summary>
        <div class="bench-fold-head">
          <h3>暂搁 / 已归档账号（${pausedRows.length} 个）</h3>
          <div class="bench-fold-stats"><span>保留历史数据 · 不计入主盘与 KPI</span></div>
        </div>
      </summary>
      <div class="bench-fold-body">
        <div class="tw"><table><thead><tr><th>账号</th><th>状态</th><th>名单</th><th>分组</th><th>原因说明</th><th class="n">历史粉丝</th><th class="n">近 30 天发帖</th><th class="n">近 30 天浏览</th><th></th></tr></thead><tbody>${pausedRows.map(acc => `<tr>
          <td><a href="#/posts/${encodeURIComponent(acc.handle)}"><b>${esc(acc.displayName)}</b></a>${showHandle ? `<div class="fine">@${esc(acc.handle)}</div>` : ''}</td>
          <td>${acc.status === 'archived' ? '<span class="st-chip off">已归档</span>' : '<span class="st-chip idle">暂搁</span>'}</td>
          <td>${acc.list === 'benchmark' ? '<span class="grp-pill grp-bench">对标</span>' : '<span class="grp-pill grp-drama">矩阵</span>'}</td>
          <td>${groupPill(acc.group, acc.list)}</td>
          <td>${esc(acc.reason)}</td>
          <td class="n">${num(acc.followers)}</td>
          <td class="n">${num(acc.posts30)}</td>
          <td class="n">${num(acc.impressions30)}</td>
          <td style="text-align:right"><button class="btn" type="button" data-resume="${esc(acc.handle)}">恢复运营</button></td>
        </tr>`).join('')}</tbody></table></div>
      </div>
    </details>` : '';

    return `${briefingHtml}
      ${renderKpiCard(O.kpi, { compact: true })}
      ${controls}
      ${cards}
      ${sec('矩阵账号', `${myRows.length} 个号 · ${label}（不含参考对标）`)}
      ${myTablePanel}
      ${benchPanel}
      ${pausedPanel}
      <div class="grid2" style="margin-top:16px">
        <div>${sec(`${label}浏览趋势`, '悬停看各账号发帖与曝光')}<div class="panel"><div class="chartbox" id="c-trend"></div></div></div>
        <div>${sec('账号与赛道对比', `${label} · 悬停看明细`)}<div class="panel"><div id="c-compare"></div></div></div>
      </div>
      ${slotPanel}
      <div id="sec-followers">${sec('粉丝走势')}<div class="panel"><div class="chartbox" id="c-matrix"></div></div></div>`;
  }
  function niceScale(peak) {
    const safe = Math.max(peak, 1);
    const step = Math.pow(10, Math.floor(Math.log10(safe)));
    const unit = safe / step;
    return (unit <= 1 ? 1 : unit <= 1.5 ? 1.5 : unit <= 2 ? 2 : unit <= 3 ? 3 : unit <= 4 ? 4 : unit <= 5 ? 5 : unit <= 7.5 ? 7.5 : 10) * step;
  }
  function drawTrend(view) {
    const el = document.querySelector('#c-trend');
    if (!el) return;
    const data = view.trend || [];
    const width = el.clientWidth, height = el.clientHeight || 220;
    if (!data.length || width < 60) { el.innerHTML = ''; return; }
    const totalImp = data.reduce((s, d) => s + (d.impressions || 0), 0);
    const totalPosts = data.reduce((s, d) => s + (d.posts || 0), 0);
    if (totalImp === 0 && totalPosts === 0) {
      el.innerHTML = '<div class="empty" style="height:180px">这个周期还没有发帖记录</div>';
      return;
    }
    const peak = niceScale(Math.max(...data.map(d => d.impressions || 0), 1));
    const left = 48, right = 14, top = 20, bottom = 26;
    const plotW = width - left - right, plotH = height - top - bottom;
    const stepX = plotW / data.length;
    const barW = Math.max(4, Math.min(28, stepX * 0.62));
    const Y = (v) => top + plotH - (v / peak) * plotH;
    const labelEvery = data.length > 14 ? Math.ceil(data.length / 7) : 1;
    let svg = `<svg width="${width}" height="${height}">`;
    for (const tick of [0, peak / 2, peak]) {
      svg += `<line x1="${left}" x2="${width - right}" y1="${Y(tick).toFixed(1)}" y2="${Y(tick).toFixed(1)}" stroke="rgba(0,0,0,.07)"/>`;
      svg += `<text x="${left - 6}" y="${(Y(tick) + 4).toFixed(1)}" text-anchor="end" style="font-size:11px;fill:var(--t3)">${esc(shortNum(tick))}</text>`;
    }
    data.forEach((item, index) => {
      const cx = left + stepX * index + stepX / 2;
      const colX = left + stepX * index;
      const val = item.impressions || 0;
      const y = Y(val);
      const h = Math.max(val > 0 ? 2 : 0, top + plotH - y);
      const fill = val > 200000 ? '#d70015' : '#4f46e5';
      const accs = Array.isArray(item.accounts) ? item.accounts : [];
      const tipLines = [`${item.label} · 合计 ${item.posts} 帖 · 曝光 ${val.toLocaleString('zh-CN')}`];
      if (accs.length) {
        for (const a of accs.slice(0, 8)) {
          tipLines.push(`${a.displayName}  ${a.posts} 帖 · 曝光 ${Number(a.impressions || 0).toLocaleString('zh-CN')}`);
        }
        if (accs.length > 8) tipLines.push(`… 等其余 ${accs.length - 8} 个账号`);
      } else {
        tipLines.push('该时段无矩阵发帖');
      }
      const tipAttr = esc(tipLines.join('\n'));
      svg += `<g class="trend-col">`;
      svg += `<rect class="trend-bg" x="${colX.toFixed(1)}" y="${top}" width="${stepX.toFixed(1)}" height="${plotH}" rx="4" fill="transparent"/>`;
      if (h > 0) svg += `<rect class="trend-bar" x="${(cx - barW / 2).toFixed(1)}" y="${(top + plotH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}" opacity=".85"/>`;
      if (item.posts > 0 && data.length <= 10) {
        svg += `<text x="${cx.toFixed(1)}" y="${Math.max(12, top + plotH - h - 4).toFixed(1)}" text-anchor="middle" style="font-size:10px;fill:var(--t2)">${item.posts}帖</text>`;
      }
      if (index % labelEvery === 0 || index === data.length - 1) {
        svg += `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" style="font-size:11px;fill:var(--t3)">${esc(item.label)}</text>`;
      }
      svg += `<rect class="trend-hit" x="${colX.toFixed(1)}" y="${top}" width="${stepX.toFixed(1)}" height="${plotH + bottom}" fill="transparent" data-tip="${tipAttr}"/>`;
      svg += '</g>';
    });
    el.innerHTML = svg + '</svg>';
  }
  function drawCompare(view) {
    const el = document.querySelector('#c-compare');
    if (!el) return;
    const rows = [...(view.rows || [])].filter(r => r.list !== 'benchmark').sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
    if (!rows.length) { el.innerHTML = '<div class="empty" style="height:120px">暂无矩阵账号</div>'; return; }
    const maxVal = Math.max(...rows.map(r => r.impressions || 0), 1);
    const bars = rows.map(row => {
      const val = row.impressions || 0;
      const pct = val > 0 ? Math.max(3, Math.round(val / maxVal * 100)) : 0;
      const color = val > 200000 ? '#d70015' : (String(row.group || '').includes('短剧') ? '#4f46e5' : (String(row.group || '').includes('真人') ? '#d97706' : '#0f766e'));
      const tipLines = [
        `${accountTitle(row)}（${row.group || '未分组'}）`,
        `曝光：${row.impressions == null ? '未获取' : Number(row.impressions).toLocaleString('zh-CN')} · 发帖：${row.posts ?? '未获取'}`,
        `粉丝：${row.followers == null ? '未获取' : Number(row.followers).toLocaleString('zh-CN')}${row.growth != null ? `（${row.growth > 0 ? '+' : ''}${Number(row.growth).toLocaleString('zh-CN')}）` : ''}`,
        `互动率：${row.engagementRate == null ? '未获取' : `${row.engagementRate}%`} · 藏‰：${row.bookmarkPermille == null ? '未获取' : `${Number(row.bookmarkPermille).toFixed(2)}‰`}`,
      ];
      return `<div class="cmp-row" data-tip="${esc(tipLines.join('\n'))}">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;margin-bottom:4px;gap:8px">
          <span><a href="#/posts/${encodeURIComponent(row.identity)}"><b>${esc(accountTitle(row))}</b></a> ${groupPill(row.group, row.list)}</span>
          <span style="color:var(--t2)">${row.impressions == null ? '未获取' : esc(Number(row.impressions).toLocaleString('zh-CN'))}${row.posts != null ? ` · ${row.posts}帖` : ''}</span>
        </div>
        <div style="height:8px;background:rgba(0,0,0,.06);border-radius:99px;overflow:hidden"><div style="width:${pct}%;height:100%;background:${color};border-radius:99px"></div></div>
      </div>`;
    }).join('');
    const groups = (view.summary?.groups || []);
    const groupHtml = groups.length > 1 ? `<div style="border-top:1px solid rgba(0,0,0,.07);margin-top:10px;padding-top:10px;display:flex;flex-wrap:wrap;gap:8px;font-size:12px;color:var(--t2)">${groups.map(g => {
      const gTip = [
        `${g.group} 赛道（${g.accounts} 个号）`,
        `总曝光：${g.impressions == null ? '未获取' : Number(g.impressions).toLocaleString('zh-CN')} · 发帖：${g.posts ?? '未获取'}`,
        `总粉丝：${g.followers == null ? '未获取' : Number(g.followers).toLocaleString('zh-CN')}`,
        `互动率：${g.engagementRate == null ? '未获取' : `${g.engagementRate}%`} · 深互动：${g.deepShare == null ? '未获取' : `${g.deepShare}%`}`,
      ].join('\n');
      return `<span class="cmp-grp-pill" data-tip="${esc(gTip)}">${groupPill(g.group)} 浏览 ${g.impressions == null ? '未获取' : esc(Number(g.impressions).toLocaleString('zh-CN'))}${g.engagementRate == null ? '' : ` · 互动 ${esc(g.engagementRate)}%`}</span>`;
    }).join('')}</div>` : '';
    el.innerHTML = bars + groupHtml;
  }
  function drawMatrix(O, opts = {}) {
    const view = viewOf(O, opts.range || '7d');
    drawTrend(view);
    drawCompare(view);
    const el = document.querySelector('#c-matrix');
    if (!el) return;
    const colors = ['#4f46e5', '#16a34a', '#0071e3', '#d97706', '#d70015', '#0f766e', '#db2777'];
    const seriesRows = (O.matrixViews?.['7d']?.rows || O.matrix || view.rows || []).filter(r => r.list !== 'benchmark');
    const series = seriesRows.map(row => ({
      name: accountTitle(row),
      pts: (row.series || []).map(point => [Date.parse(point.at), point.followers]).filter(point => Number.isFinite(point[0]) && point[1] != null),
    })).filter(row => row.pts.length >= 2);
    const width = el.clientWidth, height = el.clientHeight || 260;
    const points = series.flatMap(row => row.pts);
    const span = points.length ? Math.max(...points.map(point => point[0])) - Math.min(...points.map(point => point[0])) : 0;
    const wrap = document.querySelector('#sec-followers');
    if (!series.length || width < 60 || span < 3600e3) {
      el.innerHTML = '';
      if (wrap) wrap.style.display = 'none';
      return;
    }
    if (wrap) wrap.style.display = '';
    const left = 52, right = 88, top = 14, bottom = 22;
    const x0 = Math.min(...points.map(point => point[0])), x1 = Math.max(...points.map(point => point[0]));
    const scale = niceScale(Math.max(...points.map(point => point[1]), 1));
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
  function medianOf(values) {
    const sorted = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  function drawPostCharts(posts, baselines = {}) {
    const barEl = document.querySelector('#c-post-bars');
    const quadEl = document.querySelector('#c-post-quad');
    if (barEl) {
      const recent = [...posts].slice(0, 20).reverse();
      const width = barEl.clientWidth, height = barEl.clientHeight || 220;
      if (!recent.length || width < 60) {
        barEl.innerHTML = '';
      } else {
        const baselineVals = recent.map(p => baselines[p.postId]).filter(v => typeof v === 'number');
        const peak = niceScale(Math.max(...recent.map(p => p.impressions || 0), ...baselineVals, 1));
        const left = 48, right = 14, top = 20, bottom = 26;
        const plotW = width - left - right, plotH = height - top - bottom;
        const stepX = plotW / recent.length;
        const barW = Math.max(6, Math.min(26, stepX * 0.65));
        const Y = (v) => top + plotH - (v / peak) * plotH;
        const labelEvery = recent.length > 10 ? Math.ceil(recent.length / 6) : 1;
        let svg = `<svg width="${width}" height="${height}">`;
        for (const tick of [0, peak / 2, peak]) {
          svg += `<line x1="${left}" x2="${width - right}" y1="${Y(tick).toFixed(1)}" y2="${Y(tick).toFixed(1)}" stroke="rgba(0,0,0,.07)"/>`;
          svg += `<text x="${left - 6}" y="${(Y(tick) + 4).toFixed(1)}" text-anchor="end" style="font-size:11px;fill:var(--t3)">${esc(shortNum(tick))}</text>`;
        }
        const linePts = [];
        recent.forEach((post, index) => {
          const cx = left + stepX * index + stepX / 2;
          const val = post.impressions || 0;
          const h = Math.max(val > 0 ? 2 : 0, top + plotH - Y(val));
          const base = baselines[post.postId];
          if (typeof base === 'number' && Number.isFinite(base)) linePts.push(`${cx.toFixed(1)},${Y(base).toFixed(1)}`);
          const fill = post.viral?.absolute ? '#d70015' : (typeof base === 'number' && base >= 500 && val < base * 0.2 ? '#d97706' : '#4f46e5');
          const tip = `${dayShort(post.createdAt)} · 浏览 ${val.toLocaleString('zh-CN')}${typeof base === 'number' ? ` · 滚动中位 ${base.toLocaleString('zh-CN')}` : ''} · 互动率 ${post.engagementRate == null ? '未获取' : `${post.engagementRate}%`} · ${(post.text || '').slice(0, 30)}`;
          const href = safeUrl(post.url);
          svg += `<g><title>${esc(tip)}</title>`;
          if (href) svg += `<a href="${href}" target="_blank" rel="noopener noreferrer">`;
          if (h > 0) svg += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(top + plotH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}" opacity=".82"/>`;
          if (href) svg += '</a>';
          if (index % labelEvery === 0 || index === recent.length - 1) {
            svg += `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" style="font-size:11px;fill:var(--t3)">${esc(dayShort(post.createdAt))}</text>`;
          }
          svg += '</g>';
        });
        if (linePts.length >= 2) {
          svg += `<polyline points="${linePts.join(' ')}" fill="none" stroke="#ea580c" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round"/>`;
          svg += `<text x="${width - right - 2}" y="12" text-anchor="end" style="font-size:10.5px;fill:#ea580c">--- 滚动中位基线</text>`;
        }
        barEl.innerHTML = svg + '</svg>';
      }
    }
    if (quadEl) {
      const pts = posts.filter(p => p.impressions != null && p.engagementRate != null);
      const width = quadEl.clientWidth, height = quadEl.clientHeight || 220;
      if (pts.length < 2 || width < 60) {
        quadEl.innerHTML = pts.length ? '' : '<div class="empty" style="height:180px">暂无可对比帖子</div>';
        return;
      }
      const maxX = niceScale(Math.max(...pts.map(p => p.impressions), 10));
      const maxY = niceScale(Math.max(...pts.map(p => p.engagementRate), 2));
      const medX = medianOf(pts.map(p => p.impressions));
      const medY = medianOf(pts.map(p => p.engagementRate));
      const left = 44, right = 18, top = 16, bottom = 26;
      const plotW = width - left - right, plotH = height - top - bottom;
      const X = (v) => left + Math.min(1, v / maxX) * plotW;
      const Y = (v) => top + plotH - Math.min(1, v / maxY) * plotH;
      let svg = `<svg width="${width}" height="${height}">`;
      svg += `<rect x="${left}" y="${top}" width="${plotW}" height="${plotH}" fill="rgba(0,0,0,.015)" stroke="rgba(0,0,0,.08)"/>`;
      svg += `<line x1="${X(medX).toFixed(1)}" x2="${X(medX).toFixed(1)}" y1="${top}" y2="${top + plotH}" stroke="rgba(0,0,0,.22)" stroke-dasharray="4 4"/>`;
      svg += `<line x1="${left}" x2="${left + plotW}" y1="${Y(medY).toFixed(1)}" y2="${Y(medY).toFixed(1)}" stroke="rgba(0,0,0,.22)" stroke-dasharray="4 4"/>`;
      svg += `<text x="${left - 6}" y="${top + 4}" text-anchor="end" style="font-size:11px;fill:var(--t3)">${esc(maxY)}%</text>`;
      svg += `<text x="${left - 6}" y="${top + plotH}" text-anchor="end" style="font-size:11px;fill:var(--t3)">0%</text>`;
      svg += `<text x="${left + plotW}" y="${height - 8}" text-anchor="end" style="font-size:11px;fill:var(--t3)">浏览 ${esc(shortNum(maxX))}</text>`;
      svg += `<text x="${left + plotW - 4}" y="${top + 14}" text-anchor="end" style="font-size:10px;fill:#16a34a">高浏览·高互动</text>`;
      svg += `<text x="${left + 4}" y="${top + 14}" text-anchor="start" style="font-size:10px;fill:#0071e3">低浏览·高互动</text>`;
      for (const p of pts) {
        const hiX = p.impressions >= medX;
        const hiY = p.engagementRate >= medY;
        const color = hiX && hiY ? '#16a34a' : (!hiX && hiY ? '#0071e3' : (hiX && !hiY ? '#d97706' : '#8e8e93'));
        const tip = `${dayShort(p.createdAt)} · 浏览 ${p.impressions.toLocaleString('zh-CN')} · 互动率 ${p.engagementRate}% · 深互动 ${p.deepShare == null ? '未获取' : `${p.deepShare}%`} · ${(p.text || '').slice(0, 36)}`;
        const href = safeUrl(p.url);
        svg += `<g><title>${esc(tip)}</title>`;
        if (href) svg += `<a href="${href}" target="_blank" rel="noopener noreferrer">`;
        svg += `<circle cx="${X(p.impressions).toFixed(1)}" cy="${Y(p.engagementRate).toFixed(1)}" r="${p.viral?.absolute ? 6 : 4.5}" fill="${color}" stroke="#fff" stroke-width="1.5" opacity=".9"/>`;
        if (href) svg += '</a>';
        svg += '</g>';
      }
      quadEl.innerHTML = svg + '</svg>';
    }
  }
  function renderKpiCard(kpi, { compact = false } = {}) {
    if (!kpi) return '';
    const period = `${String(kpi.periodStart || '').slice(5)} ~ ${String(kpi.periodEnd || '').slice(5)}`;
    const dayMeta = `第 ${kpi.daysElapsed || 1}/${kpi.daysTotal || 30} 天 · 每月 ${kpi.cycleStartDay || 1} 号起算`;
    if (!kpi.configured) {
      return `<div class="panel kpi-card">
        <div class="kpi-head">
          <h3>月度曝光 KPI</h3>
          <div class="kpi-meta"><span>${esc(period)}</span><span>${esc(dayMeta)}</span><a class="btn" href="#/system" style="padding:4px 12px;font-size:12px">设置月度目标</a></div>
        </div>
        <div class="kpi-nums" style="margin-bottom:0">
          <div class="kpi-big">${esc(Number(kpi.actual || 0).toLocaleString('zh-CN'))}<small>本周期累计曝光（${kpi.postCount || 0} 帖）</small></div>
          <span style="font-size:12.5px;color:var(--t3)">尚未设置月度目标，去系统页填个数字即可追踪进度</span>
        </div>
      </div>`;
    }
    const pctNum = Number(kpi.pct || 0);
    const barW = Math.min(100, Math.max(pctNum > 0 ? 1.5 : 0, pctNum));
    const done = kpi.exceeded > 0 || kpi.remaining === 0;
    const statusText = done
      ? `<span class="kpi-delta ok">已超额完成 +${esc(Number(kpi.exceeded || 0).toLocaleString('zh-CN'))}（${esc(pctNum.toFixed(1))}%）</span>`
      : `<span class="kpi-delta left">距离目标还差 ${esc(Number(kpi.remaining || 0).toLocaleString('zh-CN'))} · 剩余日均需 ${esc(Number(kpi.dailyNeeded || 0).toLocaleString('zh-CN'))}</span>`;
    return `<div class="panel kpi-card"${compact ? ' style="padding:12px 16px"' : ''}>
      <div class="kpi-head">
        <h3>月度曝光 KPI</h3>
        <div class="kpi-meta"><span>${esc(period)}</span><span>${esc(dayMeta)}</span><a href="#/system" style="color:var(--accent)">调整目标</a></div>
      </div>
      <div class="kpi-nums">
        <div class="kpi-big">${esc(Number(kpi.actual || 0).toLocaleString('zh-CN'))}<small>/ 目标 ${esc(Number(kpi.target || 0).toLocaleString('zh-CN'))}（${esc(pctNum.toFixed(1))}%）</small></div>
        ${statusText}
      </div>
      <div class="kpi-bar ${done ? 'done' : ''}"><i style="width:${barW.toFixed(1)}%"></i></div>
    </div>`;
  }
  function screen(O) {
    const v7 = viewOf(O, '7d');
    const v30 = viewOf(O, '30d');
    const my7 = (v7.rows || []).filter(r => r.list !== 'benchmark');
    const my30Map = new Map((v30.rows || []).filter(r => r.list !== 'benchmark').map(r => [r.identity, r]));
    const sum7 = v7.summary || {};
    const sum30 = v30.summary || {};
    const kpiHtml = renderKpiCard(O.kpi);

    if (!my7.length) {
      return `${kpiHtml}
        <div class="panel"><div class="site-off empty" style="height:36vh">还没有观察账号。</div></div>`;
    }

    const rateSub = [
      sum7.engagementRate == null ? '' : `互动 ${esc(sum7.engagementRate)}%`,
      sum7.bookmarkPermille == null ? '' : `藏 ${esc(Number(sum7.bookmarkPermille).toFixed(2))}‰`,
      sum7.deepShare == null ? '' : `深互 ${esc(sum7.deepShare)}%`,
    ].filter(Boolean).join(' · ');
    const post7Mom = sum7.mom ? momBadge(sum7.mom.postsPct, sum7.mom.prevLabel, sum7.mom.postsDelta, sum7.mom.prevPosts) : '';
    const imp7Mom = sum7.mom ? momBadge(sum7.mom.impressionsPct, sum7.mom.prevLabel, sum7.mom.impressionsDelta, sum7.mom.prevImpressions) : '';
    const imp30Mom = sum30.mom ? momBadge(sum30.mom.impressionsPct, sum30.mom.prevLabel, sum30.mom.impressionsDelta, sum30.mom.prevImpressions) : '';
    const cards = `<div class="grid g4">${tile('总粉丝', num(sum7.followers), `${my7.length} 个号`, 'accent-blue')}${tile('近 7 天发帖', num(sum7.posts), [post7Mom, `近 30 天 ${num(sum30.posts)} 帖`].filter(Boolean).join(' · '), 'accent-indigo')}${tile('近 7 天浏览', num(sum7.impressions), [imp7Mom, rateSub].filter(Boolean).join(' · '), 'accent-amber')}${tile('近 30 天浏览', num(sum30.impressions), [imp30Mom, sum7.anomalyCount ? `${sum7.anomalyCount} 个异常提醒` : '状态平稳'].filter(Boolean).join(' · '), 'accent-green')}</div>`;

    // 异常雷达 + 近期高光帖
    const flagged = my7.filter(r => (r.anomalies || []).length || (r.gap && r.gap !== '养号中'));
    const radarHtml = flagged.length
      ? flagged.slice(0, 6).map(r => `<div class="radar-item"><a href="#/posts/${encodeURIComponent(r.identity)}"><b>${esc(accountTitle(r))}</b></a>${anomalyChips(r.anomalies, r.gap)}</div>`).join('')
      : '<div class="empty" style="height:76px">目前无异常提醒</div>';
    const topPosts = (O.posts || [])
      .filter(p => p.list !== 'benchmark' && p.impressions != null)
      .sort((a, b) => (b.impressions || 0) - (a.impressions || 0))
      .slice(0, 4);
    const topPostHtml = topPosts.length
      ? topPosts.map(p => `<a class="radar-item" href="#/post/${encodeURIComponent(p.postId)}" style="text-decoration:none;color:inherit"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><b>${esc(p.displayName || `@${p.handle}`)}</b> · ${esc((p.text || '').slice(0, 26) || '无正文')}</span><span style="flex:none;font-weight:600;color:var(--accent)">${esc(shortNum(p.impressions))}</span></a>`).join('')
      : '<div class="empty" style="height:76px">暂无近期推文</div>';

    // 各账号独立 30 天每日曝光走势卡（统一保底刻度，真实反映量级差距）
    const ordered = [...my7].sort((a, b) => ((my30Map.get(b.identity)?.impressions || 0) - (my30Map.get(a.identity)?.impressions || 0)));
    const palette = ['#e11d48', '#d97706', '#4f46e5', '#0071e3', '#16a34a', '#0f766e', '#9333ea'];
    const accCards = ordered.map((row, idx) => {
      const r30 = my30Map.get(row.identity) || row;
      const color = palette[idx % palette.length];
      const badge = (row.anomalies || []).length
        ? anomalyChips(row.anomalies.slice(0, 1))
        : (row.gap === '养号中' ? anomalyChips([], '养号中') : '<span class="st-chip published"><i>✓</i>正常</span>');
      const cardMom = row.mom ? momBadge(row.mom.impressionsPct, row.mom.prevLabel, row.mom.impressionsDelta, row.mom.prevImpressions, true) : '';
      return `<div class="panel sc-card" data-card-href="#/posts/${encodeURIComponent(row.identity)}">
        <div class="sc-card-hd">
          <div style="display:flex;align-items:center;gap:6px;min-width:0"><b>${esc(accountTitle(row))}</b>${groupPill(row.group, row.list)}</div>
          ${badge}
        </div>
        <div class="sc-card-val">${r30.impressions == null ? '<span style="color:var(--t3);font-size:18px">未获取</span>' : esc(Number(r30.impressions).toLocaleString('zh-CN'))}</div>
        <div class="sc-card-sub">
          <span>粉丝 <b>${row.followers == null ? '未获取' : esc(Number(row.followers).toLocaleString('zh-CN'))}</b></span>
          <span>30天 <b>${r30.posts ?? 0}</b>帖</span>
          <span>互动 <b>${r30.engagementRate == null ? '–' : `${esc(r30.engagementRate)}%`}</b></span>
        </div>
        <div class="sc-curve" data-curve-handle="${esc(row.identity)}" data-curve-color="${color}"></div>
        <div class="sc-card-ft">
          <span style="display:inline-flex;align-items:center;gap:5px;min-width:0;white-space:nowrap;overflow:hidden">近7天 ${row.impressions == null ? '未获取' : esc(shortNum(row.impressions))}${cardMom ? ` ${cardMom}` : ` · ${row.posts ?? 0}帖`}</span>
          <span style="color:var(--accent);flex:none">查看单号 →</span>
        </div>
      </div>`;
    }).join('');

    return `${kpiHtml}
      ${cards}
      <div class="sc-grid">
        <div>
          ${sec('近 7 天浏览趋势', '悬停看各账号发帖与曝光 · <a href="#/matrix">看完整矩阵表 →</a>')}
          <div class="panel"><div class="chartbox" id="c-trend"></div></div>
          ${sec('近 7 天曝光构成', '各账号曝光占比 · 悬停看明细')}
          <div class="panel"><div id="c-donut"></div></div>
        </div>
        <div>
          ${sec('异常雷达', flagged.length ? `${flagged.length} 个号需留意` : '全部正常')}
          <div class="panel" style="padding:14px 16px"><div class="radar-list">${radarHtml}</div></div>
          ${sec('近 30 天高光帖', '点击看单帖走势与完整文案')}
          <div class="panel" style="padding:14px 16px"><div class="radar-list">${topPostHtml}</div></div>
        </div>
      </div>
      ${sec('账号 30 天每日曝光走势', '按真实曝光量级同尺缩放（保底刻度 2 万），高起量与低迷一目了然 · 点击进单号页')}
      <div class="sc-cards">${accCards}</div>`;
  }
  function drawDonut(view) {
    const el = document.querySelector('#c-donut');
    if (!el) return;
    const rows = [...(view.rows || [])].filter(r => r.list !== 'benchmark' && (r.impressions || 0) > 0).sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
    const total = rows.reduce((s, r) => s + (r.impressions || 0), 0);
    if (!rows.length || total <= 0) {
      el.innerHTML = '<div class="empty" style="height:120px">近 7 天暂无曝光数据</div>';
      return;
    }
    const palette = ['#4f46e5', '#0071e3', '#16a34a', '#d97706', '#e11d48', '#0f766e', '#9333ea'];
    const size = 148, cx = 74, cy = 74, r = 52, sw = 20;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    let segs = '';
    const legs = [];
    rows.forEach((row, idx) => {
      const val = row.impressions || 0;
      const frac = val / total;
      const pctStr = (frac * 100).toFixed(frac * 100 >= 10 ? 1 : 2);
      const len = Math.max(frac > 0 ? 1.5 : 0, frac * circ);
      const color = palette[idx % palette.length];
      const tip = `${accountTitle(row)}（${row.group || '未分组'}）\n近 7 天曝光：${val.toLocaleString('zh-CN')}（占比 ${pctStr}%）\n发帖：${row.posts ?? 0} 帖 · 互动率：${row.engagementRate == null ? '未获取' : `${row.engagementRate}%`}`;
      segs += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" data-tip="${esc(tip)}"/>`;
      offset += len;
      legs.push(`<div class="donut-item" data-tip="${esc(tip)}"><span class="d-l"><i style="background:${color}"></i><b>${esc(accountTitle(row))}</b></span><span class="d-r">${esc(shortNum(val))} · <b>${pctStr}%</b></span></div>`);
    });
    const svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="flex:none">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(0,0,0,.06)" stroke-width="${sw}"/>
      ${segs}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" style="font-size:15px;font-weight:700;fill:var(--t1)">${esc(shortNum(total))}</text>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" style="font-size:10.5px;fill:var(--t3)">近7天总曝光</text>
    </svg>`;
    el.innerHTML = `<div class="donut-wrap">${svg}<div class="donut-leg">${legs.join('')}</div></div>`;
  }
  function drawAccountSpark(el, pts, color) {
    if (!el || !pts || !pts.length) return;
    const width = el.clientWidth || 210;
    const height = el.clientHeight || 76;
    const padX = 4, padT = 14, padB = 6;
    const rawPeak = Math.max(...pts.map(p => p.imp || 0), 0);
    // 统一保底刻度 20,000：几百浏览的小号按真实比例贴近底部，高起量主力号才真正陡峭冲顶
    const scaleMax = Math.max(rawPeak, 20000);
    const hasData = rawPeak > 0;
    const X = (i) => padX + (pts.length > 1 ? (i / (pts.length - 1)) * (width - padX * 2) : 0);
    const Y = (v) => padT + (height - padT - padB) - (hasData ? Math.min(1, v / scaleMax) * (height - padT - padB) : 0);
    const linePts = pts.map((p, i) => `${X(i).toFixed(1)},${Y(p.imp || 0).toFixed(1)}`).join(' ');
    const baseY = (height - padB).toFixed(1);
    const areaPts = `${X(0).toFixed(1)},${baseY} ${linePts} ${X(pts.length - 1).toFixed(1)},${baseY}`;
    const gid = `sg_${Math.random().toString(36).slice(2, 8)}`;
    const stepW = (width - padX * 2) / Math.max(pts.length, 1);
    let svg = `<svg width="${width}" height="${height}"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".28"/><stop offset="100%" stop-color="${color}" stop-opacity=".02"/></linearGradient></defs>`;
    svg += `<line x1="${padX}" x2="${width - padX}" y1="${padT}" y2="${padT}" stroke="rgba(0,0,0,.05)" stroke-dasharray="3 3"/>`;
    svg += `<text x="${width - padX}" y="10" text-anchor="end" style="font-size:9.5px;fill:var(--t3)">单日峰值 ${esc(shortNum(rawPeak))} / 尺 ${esc(shortNum(scaleMax))}</text>`;
    svg += `<polygon points="${areaPts}" fill="url(#${gid})"/>`;
    svg += `<polyline points="${linePts}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    const last = pts[pts.length - 1];
    svg += `<circle cx="${X(pts.length - 1).toFixed(1)}" cy="${Y(last.imp || 0).toFixed(1)}" r="3" fill="${color}" stroke="#fff" stroke-width="1.5"/>`;
    pts.forEach((p, i) => {
      const tip = `${p.d} · 当日 ${p.p} 帖 · 当日曝光 ${Number(p.imp || 0).toLocaleString('zh-CN')}\n30天累计曝光：${Number(p.cum || 0).toLocaleString('zh-CN')}`;
      svg += `<rect x="${(padX + i * stepW).toFixed(1)}" y="0" width="${Math.max(stepW, 3).toFixed(1)}" height="${height}" fill="transparent" data-tip="${esc(tip)}"/>`;
    });
    el.innerHTML = svg + '</svg>';
  }
  function drawScreen(O) {
    const v7 = viewOf(O, '7d');
    drawTrend(v7);
    drawDonut(v7);
    const curves = O.accountCurves || {};
    document.querySelectorAll('.sc-curve[data-curve-handle]').forEach(el => {
      const handle = el.dataset.curveHandle;
      const color = el.dataset.curveColor || '#4f46e5';
      drawAccountSpark(el, curves[handle] || [], color);
    });
  }
  function drawPostCurve(snapshots = [], peerMedian = null) {
    const el = document.querySelector('#c-post-curve');
    if (!el) return;
    const pts = snapshots.filter(s => s.impressions != null && Number.isFinite(Date.parse(s.at || '')));
    const width = el.clientWidth, height = el.clientHeight || 220;
    if (!pts.length || width < 60) {
      el.innerHTML = '<div class="empty" style="height:180px">暂无采样走势点</div>';
      return;
    }
    const vals = pts.map(p => p.impressions);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const diff = maxV - minV;
    // 自动聚焦采样变化区间（避免 119,580 -> 120,560 被 0~15万纵轴压成一条死直线）
    const padV = diff > 0 ? Math.max(Math.round(diff * 0.2), 10) : Math.max(Math.round(maxV * 0.05), 10);
    const yMin = Math.max(0, minV - padV);
    const yMax = maxV + padV;
    const ySpan = Math.max(1, yMax - yMin);

    const left = 58, right = 22, top = 22, bottom = 28;
    const plotW = width - left - right, plotH = height - top - bottom;
    const times = pts.map(p => Date.parse(p.at));
    const t0 = Math.min(...times), t1 = Math.max(...times);
    const X = (i) => pts.length === 1 ? left + plotW / 2 : (t1 > t0 ? left + ((times[i] - t0) / (t1 - t0)) * plotW : left + (i / (pts.length - 1)) * plotW);
    const Y = (v) => top + plotH - ((v - yMin) / ySpan) * plotH;

    let svg = `<svg width="${width}" height="${height}">`;
    for (const tick of [yMin, yMin + ySpan / 2, yMax]) {
      svg += `<line x1="${left}" x2="${width - right}" y1="${Y(tick).toFixed(1)}" y2="${Y(tick).toFixed(1)}" stroke="rgba(0,0,0,.07)"/>`;
      svg += `<text x="${left - 6}" y="${(Y(tick) + 4).toFixed(1)}" text-anchor="end" style="font-size:11px;fill:var(--t3)">${esc(Number(Math.round(tick)).toLocaleString('zh-CN'))}</text>`;
    }
    const deltaText = pts.length >= 2 ? `采样区间净增 ${pts[pts.length - 1].impressions - pts[0].impressions >= 0 ? '+' : ''}${Number(pts[pts.length - 1].impressions - pts[0].impressions).toLocaleString('zh-CN')} · ${pts.length} 次采样` : '目前仅 1 次采样，后续每轮自动追加小时级走势点';
    const medNote = peerMedian != null ? ` · 同号中位 ${shortNum(peerMedian)}` : '';
    svg += `<text x="${width - right}" y="13" text-anchor="end" style="font-size:11px;fill:var(--t2)">${esc(deltaText + medNote)}</text>`;
    if (pts.length >= 2) {
      const line = pts.map((p, i) => `${X(i).toFixed(1)},${Y(p.impressions).toFixed(1)}`).join(' ');
      const area = `${X(0).toFixed(1)},${(top + plotH).toFixed(1)} ${line} ${X(pts.length - 1).toFixed(1)},${(top + plotH).toFixed(1)}`;
      svg += `<polygon points="${area}" fill="rgba(79,70,229,.1)"/>`;
      svg += `<polyline points="${line}" fill="none" stroke="#4f46e5" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    const labelStep = pts.length > 6 ? Math.ceil(pts.length / 5) : 1;
    pts.forEach((p, i) => {
      const cx = X(i), cy = Y(p.impressions);
      const prevImp = i > 0 ? pts[i - 1].impressions : null;
      const stepDelta = prevImp != null ? `（较上次 ${p.impressions - prevImp >= 0 ? '+' : ''}${Number(p.impressions - prevImp).toLocaleString('zh-CN')}）` : '';
      const tip = `${when(p.at)}\n浏览：${Number(p.impressions).toLocaleString('zh-CN')}${stepDelta}\n赞 ${p.likes ?? '–'} · 转 ${p.reposts ?? '–'} · 评 ${p.replies ?? '–'} · 藏 ${p.bookmarks ?? '–'}`;
      svg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="#4f46e5" stroke="#fff" stroke-width="2" data-tip="${esc(tip)}"/>`;
      if (i === 0 || i === pts.length - 1 || i % labelStep === 0) {
        const anchor = i === 0 ? 'start' : (i === pts.length - 1 ? 'end' : 'middle');
        svg += `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="${anchor}" style="font-size:11px;fill:var(--t3)">${esc(when(p.at))}</text>`;
      }
    });
    el.innerHTML = svg + '</svg>';
  }
  window.Editorial = { matrix, drawMatrix, drawPostCharts, renderTimeSlotMatrix, renderHourlyHeatmap, groupPill, anomalyChips, renderKpiCard, screen, drawScreen, drawPostCurve };
})();
