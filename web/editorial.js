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
    if (row?.stale && row?.dataTime) {
      return `${body}<div class="fine">缓存 · ${when(row.dataTime)}</div>`;
    }
    return body;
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
  function renderTimeSlotMatrix(slotData, metric = 'lift') {
    if (!slotData || (!slotData.weekday?.length && !slotData.weekend?.length)) {
      return '<div class="empty" style="height:120px">暂无时段样本</div>';
    }
    const useLift = metric === 'lift';
    const headers = (slotData.weekday || []).map(item => `<div class="slot-hdr">${esc(item.label.replace(' ', '<br>'))}</div>`).join('').replaceAll('&lt;br&gt;', '<br>');
    const allVals = [...(slotData.weekday || []), ...(slotData.weekend || [])]
      .map(item => (useLift ? item.medianLift : item.medianViews))
      .filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0);
    const maxVal = Math.max(...allVals, useLift ? 2 : 1);
    const best = useLift ? (slotData.bestLiftSlot || slotData.bestSlot) : slotData.bestSlot;
    const renderRow = (dayType, rows) => {
      const cells = rows.map(item => {
        const val = useLift ? item.medianLift : item.medianViews;
        if (!item.posts || val == null) {
          return `<div class="slot-cell" style="background:rgba(0,0,0,.02);color:var(--t3)"><div class="sv">–</div><div class="sp">${item.posts ? `${item.posts}帖` : ''}</div></div>`;
        }
        const ratio = useLift
          ? Math.min(1, Math.max(0, val / maxVal))
          : Math.min(1, Math.log10(val + 10) / Math.log10(maxVal + 10));
        const alpha = (0.09 + ratio * 0.34).toFixed(2);
        const textColor = ratio > 0.72 ? '#1e3a8a' : '#1d1d1f';
        const isBest = best && best.dayType === dayType && best.key === item.key;
        const tip = `${dayType} ${item.label}\n相对平时：${item.medianLift == null ? '–' : `${item.medianLift.toFixed(2)}x`}\n浏览中位数：${item.medianViews == null ? '–' : item.medianViews.toLocaleString('zh-CN')} · ${item.posts} 帖${item.avgRate == null ? '' : ` · 均互动 ${item.avgRate}%`}`;
        const labelText = useLift ? `${val.toFixed(1)}x` : shortNum(val);
        return `<div class="slot-cell ${isBest ? 'best' : ''}" style="background:rgba(79,70,229,${alpha});color:${textColor}" data-tip="${esc(tip)}">
          <div class="sv">${esc(labelText)}</div>
          <div class="sp">${item.posts}帖${isBest ? ' ★' : ''}</div>
        </div>`;
      }).join('');
      return `<div class="slot-rowlab">${esc(dayType)}</div>${cells}`;
    };
    const bestLine = best
      ? `<div class="fine" style="margin-top:10px">当前最佳时段：<b>${esc(best.dayType)} ${esc(best.label)}</b>（${useLift && best.medianLift != null ? `相对平时 ${best.medianLift.toFixed(2)}x · ` : ''}中位浏览 ${esc((best.medianViews || 0).toLocaleString('zh-CN'))} · ${best.posts} 帖）</div>`
      : '';
    return `<div class="slot-grid"><div></div>${headers}${renderRow('工作日', slotData.weekday || [])}${renderRow('周末', slotData.weekend || [])}</div>${bestLine}`;
  }
  function renderHourlyHeatmap(hourData, metric = 'lift') {
    if (!hourData || (!hourData.weekday?.length && !hourData.weekend?.length)) {
      return '<div class="empty" style="height:120px">暂无时段样本</div>';
    }
    const useLift = metric === 'lift';
    const headers = (hourData.weekday || []).map(item => `<div class="hour-hdr">${esc(item.label)}</div>`).join('');
    const allVals = [...(hourData.weekday || []), ...(hourData.weekend || [])]
      .map(item => (useLift ? item.medianLift : item.medianViews))
      .filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0);
    const maxVal = Math.max(...allVals, useLift ? 2 : 1);
    const best = useLift ? (hourData.bestLiftHour || hourData.bestHour) : hourData.bestHour;
    const renderRow = (dayType, rows) => {
      const cells = rows.map(item => {
        const val = useLift ? item.medianLift : item.medianViews;
        if (!item.posts || val == null) {
          return `<div class="hour-cell" style="background:rgba(0,0,0,.02);color:var(--t3)"><div class="sv">–</div></div>`;
        }
        const ratio = useLift
          ? Math.min(1, Math.max(0, val / maxVal))
          : Math.min(1, Math.log10(val + 10) / Math.log10(maxVal + 10));
        const alpha = (0.08 + ratio * 0.68).toFixed(2);
        const textColor = ratio > 0.62 ? '#fff' : '#7f1d1d';
        const isBest = best && best.dayType === dayType && best.hour === item.hour;
        const tip = `${dayType} ${item.label}:00–${item.label}:59（上海时间）\n相对平时：${item.medianLift == null ? '–' : `${item.medianLift.toFixed(2)}x`}\n中位浏览：${item.medianViews == null ? '–' : item.medianViews.toLocaleString('zh-CN')} · ${item.posts} 帖${item.avgRate == null ? '' : ` · 均互动 ${item.avgRate}%`}`;
        const labelText = useLift ? `${val.toFixed(1)}x` : shortNum(val);
        return `<div class="hour-cell ${isBest ? 'best' : ''}" style="background:rgba(220,38,38,${alpha});color:${textColor}" data-tip="${esc(tip)}">
          <div class="sv">${esc(labelText)}</div>
          <div class="sp">${item.posts}${isBest ? '★' : ''}</div>
        </div>`;
      }).join('');
      return `<div class="slot-rowlab">${esc(dayType)}</div>${cells}`;
    };
    const bestLine = best
      ? `<div class="fine" style="margin-top:10px">最热时段（上海时间）：<b>${esc(best.dayType)} ${esc(best.label)}:00</b>（${useLift && best.medianLift != null ? `相对平时 ${best.medianLift.toFixed(2)}x · ` : ''}中位浏览 ${esc((best.medianViews || 0).toLocaleString('zh-CN'))} · ${best.posts} 帖）</div>`
      : '';
    return `<div class="hour-wrap"><div class="hour-grid"><div></div>${headers}${renderRow('工作日', hourData.weekday || [])}${renderRow('周末', hourData.weekend || [])}</div></div>${bestLine}`;
  }
  function naCell(tip, text = '–') {
    return `<span style="color:var(--t3);cursor:help" data-tip="${esc(tip)}">${esc(text)}</span>`;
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
  const ANOMALY_GUIDE_LINES = [
    '搜索不可见：第三方路人账号在 X 搜索 from:账号 返回 0 条（常见原因：敏感内容标记被安全搜索过滤、新号未入索引或临时搜索屏蔽）',
    '疑似限流：近 30 天有稳定基线（≥ 5 帖且中位 ≥ 500），但最近连续 3 帖均暴跌至中位 20% 以下且 < 500',
    '突击连发：连续断更 ≥ 3 天后，某一天突然集中发帖 ≥ 6 条（脉冲式发帖易触发节律风控）',
    '养号中：手动标记的新号养号阶段，保持监控但不触发常规告警',
    '暂搁 / 已归档：手动停更收纳，保留全部历史复盘数据，但不计入主盘与月度 KPI',
    '已封禁 / 查无此号 / 仅粉丝：账号状态异常或设为私密，导致公开只读采集无法读取',
  ];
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
      const arrow = pct > 0 ? '↑ ' : (pct < 0 ? '↓ ' : '→ ');
      const sign = pct > 0 ? '+' : '';
      const dStr = deltaVal == null ? '' : `${deltaVal > 0 ? '+' : ''}${Number(deltaVal).toLocaleString('zh-CN')}`;
      const tip = `较${prevLabel}（基线 ${Number(prevVal || 0).toLocaleString('zh-CN')}）变化 ${dStr}（${sign}${pct}%）`;
      const numTxt = pct >= 999 ? `${((pct + 100) / 100).toFixed(1)}x` : `${Math.abs(pct)}%`;
      const txt = compact ? `${arrow}${numTxt}` : `较${prevLabel} ${arrow}${numTxt}`;
      return `<span class="mom ${cls}" data-tip="${esc(tip)}">${txt}</span>`;
    }
    if (!compact && deltaVal != null && deltaVal > 0) {
      return `<span class="mom flat" data-tip="上一周期（${esc(prevLabel)}）暂无基线数据">较${esc(prevLabel)} 新起量</span>`;
    }
    return '';
  }
  const thHelp = (label, tip) => `${label}<span class="th-help" data-tip="${esc(tip)}">?</span>`;
  function buildAccountTable(listRows, sum, { showHandle, showNote = false, showGrowth = false, label }) {
    const idHead = showHandle ? '<th>账号 ID</th>' : '';
    const noteHead = showNote ? '<th>人设备注</th>' : '';
    const growthHead = showGrowth ? `<th class="n">${label}涨粉</th>` : '';
    const viralChip = viralChips({ absolute: sum.viralAbsolute, relative: sum.viralRelative });
    const body = listRows.map(row => {
      const impMom = row.mom ? momBadge(row.mom.impressionsPct, row.mom.prevLabel, row.mom.impressionsDelta, row.mom.prevImpressions, true) : '';
      const hasAnomOrGap = (row.anomalies && row.anomalies.length > 0) || Boolean(row.gap);
      const statusCell = hasAnomOrGap
        ? anomalyChips(row.anomalies, row.gap)
        : '<span class="st-chip published"><i>✓</i>正常</span>';
      const noPosts = row.posts === 0;
      const noInter = !noPosts && row.impressions != null && row.engagementRate === 0;
      const growthCell = row.growth == null ? naCell('需积累跨周期粉丝快照后自动计算') : delta(row.growth);
      const impCell = row.impressions == null && noPosts ? naCell('本周期暂无发帖') : marked(row.impressions, row);
      const rateCell = row.engagementRate == null && noPosts ? naCell('本周期暂无发帖') : marked(row.engagementRate, row, row.engagementRate == null ? '' : '%');
      const bmCell = row.bookmarkPermille == null && noPosts ? naCell('本周期暂无发帖') : permilleText(row.bookmarkPermille);
      const deepCell = row.deepShare == null && noPosts
        ? naCell('本周期暂无发帖')
        : (row.deepShare == null && noInter ? naCell('本周期暂无互动，不计深互动占比') : num(row.deepShare, '%'));
      const tagCell = row.hashtagRate == null ? naCell('本周期暂无发帖') : `${row.hashtagRate}%`;
      return `<tr>
      <td><a href="#/posts/${encodeURIComponent(row.identity)}"><b>${esc(accountTitle(row))}</b></a></td>
      ${showHandle ? `<td class="fine">@${esc(row.identity)}</td>` : ''}
      <td>${groupPill(row.group, row.list)}</td>
      ${showNote ? `<td>${row.note ? esc(row.note) : '<span style="color:var(--t3)">未填写</span>'}</td>` : ''}
      <td class="n">${marked(row.followers, row)}</td>
      ${showGrowth ? `<td class="n">${growthCell}</td>` : ''}
      <td class="n">${marked(row.posts, row)}</td>
      <td class="n col-imp"><span class="num-mom"><span class="num-v">${impCell}</span><span class="mom-slot">${impMom}</span></span></td>
      <td class="n">${rateCell}</td>
      <td class="n">${bmCell}</td>
      <td class="n">${deepCell}</td>
      <td class="n">${tagCell}</td>
      <td>${viralCell(row)}</td>
      <td>${statusCell}</td>
    </tr>`;
    }).join('');
    const sumMom = sum.mom ? momBadge(sum.mom.impressionsPct, sum.mom.prevLabel, sum.mom.impressionsDelta, sum.mom.prevImpressions, true) : '';
    const sumNoPosts = sum.posts === 0;
    const sumGrowthCell = sum.growth == null ? naCell('需积累跨周期粉丝快照后自动计算') : delta(sum.growth);
    const foot = `<tfoot><tr style="font-weight:600;background:rgba(0,0,0,.025)">
      <td>合计</td>
      ${showHandle ? '<td></td>' : ''}
      <td>${listRows.length} 个号</td>
      ${showNote ? '<td></td>' : ''}
      <td class="n">${num(sum.followers)}</td>
      ${showGrowth ? `<td class="n">${sumGrowthCell}</td>` : ''}
      <td class="n">${num(sum.posts)}</td>
      <td class="n col-imp"><span class="num-mom"><span class="num-v">${sum.impressions == null && sumNoPosts ? naCell('本周期暂无发帖') : num(sum.impressions)}</span><span class="mom-slot">${sumMom}</span></span></td>
      <td class="n">${sum.engagementRate == null && sumNoPosts ? naCell('本周期暂无发帖') : num(sum.engagementRate, '%')}</td>
      <td class="n">${sum.bookmarkPermille == null && sumNoPosts ? naCell('本周期暂无发帖') : permilleText(sum.bookmarkPermille)}</td>
      <td class="n">${sum.deepShare == null && sumNoPosts ? naCell('本周期暂无发帖') : num(sum.deepShare, '%')}</td>
      <td></td>
      <td>${viralChip}</td>
      <td>${sum.anomalyCount ? `<span class="st-chip awaiting_user">${sum.anomalyCount} 项提醒</span>` : '<span class="st-chip published"><i>✓</i>全部正常</span>'}</td>
    </tr></tfoot>`;
    const hRate = thHelp('互动率', '互动率 = (赞 + 转 + 评 + 引用 + 藏) ÷ 总浏览量 × 100%\n用于衡量内容吸引用户互动的整体效率，一般 ≥ 2% 表现较好');
    const hBm = thHelp('藏‰', '千次浏览收藏率 = 收藏数 ÷ 浏览量 × 1000‰\n衡量内容留存与干货价值，≥ 10‰ 属于高价值留存内容');
    const hDeep = thHelp('深互动', '深互动占比 = (转 + 评 + 引用 + 藏) ÷ 总互动 × 100%\n剔除轻量点赞后，反映帖子引发讨论、转发和收藏的深度粘性');
    const hTag = thHelp('#标签', '带 # 话题标签的帖子占比\n适量精准标签有助冷启动归类，但堆砌过多或敏感标签易降权');
    const hViral = thHelp('爆款', '高曝光爆款帖统计\n统计单帖曝光达 20 万以上的高传播帖子数（可在单帖页查看同号倍数）');
    return `<div class="tw"><table><thead><tr><th>账号</th>${idHead}<th>分组</th>${noteHead}<th class="n">粉丝</th>${growthHead}<th class="n">${label}发帖</th><th class="n col-imp"><span class="num-mom"><span class="num-v">${label}浏览</span><span class="mom-slot"></span></span></th><th class="n">${hRate}</th><th class="n">${hBm}</th><th class="n">${hDeep}</th><th class="n">${hTag}</th><th>${hViral}</th><th>状态/异常</th></tr></thead><tbody>${body}</tbody>${foot}</table></div>`;
  }
  function matrix(O, opts = {}) {
    const range = opts.range || '7d';
    const showHandle = opts.showHandle === true;
    const showNote = opts.showNote === true;
    const showGrowth = opts.showGrowth === true;
    const slotScope = opts.slotScope || 'all';
    const slotLang = opts.slotLang || 'all';
    const slotMode = opts.slotMode || '24h';
    const slotMetric = opts.slotMetric === 'views' ? 'views' : 'lift';
    const slotRange = ['7d', '14d', '30d'].includes(opts.slotRange) ? opts.slotRange : '30d';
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
    const anomGuidePill = `<span class="st-chip awaiting_user anom-chip algo-pill" tabindex="0" data-tip-title="异常标签说明" data-tip-badge="打标规则" data-tip-level="idle" data-tip-lines="${esc(JSON.stringify(ANOMALY_GUIDE_LINES))}"><i>?</i>异常标签说明</span>`;
    const algoPill = `<span class="st-chip scheduled anom-chip algo-pill" tabindex="0" data-tip-title="X 推荐算法参考权重" data-tip-badge="参考分值" data-tip-level="idle" data-tip-lines="${esc(JSON.stringify(ALGO_WEIGHT_LINES))}"><i>i</i>算法权重参考</span>`;
    const briefingHtml = renderBriefing(O.briefing);
    const tabs = `<div class="ctabs" style="margin:0">${[['1d', '当天'], ['7d', '近 7 天'], ['14d', '近 14 天'], ['30d', '近 30 天']].map(([key, text]) => `<button class="ct ${range === key ? 'on' : ''}" type="button" data-matrix-range="${key}">${text}</button>`).join('')}</div>`;
    const controls = `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:6px">${tabs}<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">${anomGuidePill}${algoPill}</div></div>`;
    // 按曝光加权汇总各赛道表现，收进表格底部作为清爽脚注（不夹在顶部与表格之间）
    const trackMap = new Map();
    for (const r of myRows) {
      const g = r.group || '其他';
      const cur = trackMap.get(g) || { group: g, count: 0, imp: 0, posts: 0, inter: 0 };
      const imp = Number(r.impressions) || 0;
      const inter = (Number(r.likes) || 0) + (Number(r.reposts) || 0) + (Number(r.replies) || 0) + (Number(r.quotes) || 0) + (Number(r.bookmarks) || 0);
      cur.count += 1;
      cur.imp += imp;
      cur.posts += Number(r.posts) || 0;
      cur.inter += inter;
      trackMap.set(g, cur);
    }
    const trackFooter = trackMap.size > 1
      ? `<div class="track-strip" style="margin-top:10px;padding-top:10px"><span style="color:var(--t3);font-weight:500">分赛道小计</span>${[...trackMap.values()].sort((a, b) => b.imp - a.imp).map(t => {
        const eng = t.imp > 0 ? `${(t.inter / t.imp * 100).toFixed(1)}%` : '–';
        return `<span style="display:inline-flex;align-items:center;gap:6px">${groupPill(t.group, 'matrix')}<span>${t.count} 号 · 浏览 <b>${esc(shortNum(t.imp))}</b> · ${t.posts} 帖 · 互动 <b>${eng}</b></span></span>`;
      }).join('')}</div>`
      : '';

    const latestMs = myRows.reduce((m, r) => {
      const t = Date.parse(r.dataTime || r.lastSuccess || '');
      return Number.isFinite(t) && t > m ? t : m;
    }, 0);
    const latestUpdate = latestMs ? `最近更新 ${when(new Date(latestMs).toISOString())}` : '尚未采集';
    const isSyncing = Boolean(O.ops?.running);
    const idToggle = `<label class="swrow" style="gap:6px;margin:0"><input class="switch" type="checkbox" id="toggle-handle-id" ${showHandle ? 'checked' : ''}><span>显示账号 ID</span></label>`;
    const noteToggle = `<label class="swrow" style="gap:6px;margin:0"><input class="switch" type="checkbox" id="toggle-note-col" ${showNote ? 'checked' : ''}><span>显示人设备注</span></label>`;
    const growthToggle = `<label class="swrow" style="gap:6px;margin:0"><input class="switch" type="checkbox" id="toggle-growth-col" ${showGrowth ? 'checked' : ''}><span>显示${esc(label)}涨粉</span></label>`;
    const refreshBtn = `<button class="btn" type="button" data-ops-sync="matrix" ${isSyncing ? 'disabled' : ''} style="padding:4px 12px;font-size:12px">${isSyncing ? '采集中…' : '↻ 刷新数据'}</button>`;
    const matrixBar = `<div class="tbl-bar" style="margin-top:14px"><h2>矩阵账号</h2><div class="tbl-bar-r">${idToggle}${noteToggle}${growthToggle}<span style="color:var(--t3)">${esc(latestUpdate)}</span>${refreshBtn}</div></div>`;

    const myTablePanel = myRows.length
      ? `<div class="panel">${buildAccountTable(myRows, sum, { showHandle, showNote, showGrowth, label })}${trackFooter}</div>`
      : '<div class="panel"><div class="empty" style="height:16vh">还没有观察账号。</div></div>';

    // 发帖时段热力图：标题直接用真实采集的账号数和帖子样本数说话
    const slotView = O.matrixViews?.[slotRange] || O.matrixViews?.['30d'] || view;
    const slotLabel = slotRange === '7d' ? '近 7 天' : slotRange === '14d' ? '近 14 天' : '近 30 天';
    const slotRangeTabs = `<div class="ctabs">${[['30d', '近 30 天'], ['14d', '近 14 天'], ['7d', '近 7 天']].map(([k, t]) => `<button class="ct ${slotRange === k ? 'on' : ''}" type="button" data-slot-range="${k}">${t}</button>`).join('')}</div>`;
    const slotScopeTabs = `<div class="ctabs">${[['all', '全样本 (推荐)'], ['matrix', '仅矩阵'], ['benchmark', '仅对标']].map(([k, t]) => `<button class="ct ${slotScope === k ? 'on' : ''}" type="button" data-slot-scope="${k}">${t}</button>`).join('')}</div>`;
    const slotMetricTabs = `<div class="ctabs">${[['lift', '相对倍率 (防大号带偏)'], ['views', '绝对浏览']].map(([k, t]) => `<button class="ct ${slotMetric === k ? 'on' : ''}" type="button" data-slot-metric="${k}">${t}</button>`).join('')}</div>`;
    const slotLangTabs = `<div class="ctabs">${[['all', '全语种'], ['zh', '中文'], ['en', '英文']].map(([k, t]) => `<button class="ct ${slotLang === k ? 'on' : ''}" type="button" data-slot-lang="${k}">${t}</button>`).join('')}</div>`;
    const slotModeTabs = `<div class="ctabs">${[['24h', '24 小时红热力'], ['6s', '6 档时段']].map(([k, t]) => `<button class="ct ${slotMode === k ? 'on' : ''}" type="button" data-slot-mode="${k}">${t}</button>`).join('')}</div>`;
    const analysisNode = slotView.timeAnalysis?.[slotScope]?.[slotLang] || null;
    const slotRows = (slotView.rows || []).filter(r => slotScope === 'all' ? true : (slotScope === 'benchmark' ? r.list === 'benchmark' : r.list !== 'benchmark'));
    const sampleAccounts = slotRows.length;
    const samplePosts = analysisNode?.hours24
      ? [...(analysisNode.hours24.weekday || []), ...(analysisNode.hours24.weekend || [])].reduce((s, h) => s + (h.posts || 0), 0)
      : slotRows.reduce((s, r) => s + (r.posts || 0), 0);
    const slotBody = analysisNode
      ? (slotMode === '24h' ? renderHourlyHeatmap(analysisNode.hours24, slotMetric) : renderTimeSlotMatrix(analysisNode.slots6, slotMetric))
      : renderTimeSlotMatrix(slotView.timeSlots?.[slotScope] || slotView.timeSlots?.all, slotMetric);
    const metricNote = slotMetric === 'lift' ? '单帖相对该号平时倍率（越红越容易起量）' : '绝对浏览中位数（越红越高）';
    const slotPanel = (slotView.timeAnalysis || slotView.timeSlots) ? `${sec(`发帖时段热力图（已采集 ${sampleAccounts} 个账号 · ${samplePosts} 帖）`, `${slotLabel} · ${metricNote}`)}<div class="panel"><div class="slot-bar">${slotRangeTabs}${slotScopeTabs}${slotMetricTabs}${slotLangTabs}${slotModeTabs}</div>${slotBody}</div>` : '';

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
        ${buildAccountTable(benchRows, benchSum, { showHandle, showNote, showGrowth, label })}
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

    const fanZoomBar = `<span class="zoom-bar"><button class="zoom-btn" type="button" data-fan-zoom="in" title="放大时间轴">+</button><button class="zoom-btn" type="button" data-fan-zoom="out" title="缩小时间轴">−</button><button class="zoom-btn" type="button" data-fan-zoom="reset">重置</button></span>`;

    return `${briefingHtml}
      ${controls}
      ${matrixBar}
      ${myTablePanel}
      ${benchPanel}
      ${pausedPanel}
      ${slotPanel}
      <div id="sec-followers">
        ${sec('净涨粉走势', `从首条采样起累计增长 · 支持滚轮/双指缩放与拖动 · ${fanZoomBar}`)}
        <div class="panel">
          <div class="chartbox zoom-box" id="c-matrix"></div>
          <div class="fan-leg" id="fan-leg"></div>
        </div>
      </div>`;
  }
  function niceScale(peak) {
    const safe = Math.max(peak, 1);
    const step = Math.pow(10, Math.floor(Math.log10(safe)));
    const unit = safe / step;
    return (unit <= 1 ? 1 : unit <= 1.5 ? 1.5 : unit <= 2 ? 2 : unit <= 3 ? 3 : unit <= 4 ? 4 : unit <= 5 ? 5 : unit <= 7.5 ? 7.5 : 10) * step;
  }
  // K 线式缩放与拖拽平移状态（分别对应大屏趋势图与矩阵粉丝图）
  const trendZoom = { start: 0, end: 1, lastView: null };
  const fanZoom = { start: 0, end: 1, lastO: null, lastOpts: null };

  function clampWindow(z, minSpan = 0.15) {
    let span = Math.max(minSpan, Math.min(1, z.end - z.start));
    let s = Math.max(0, Math.min(1 - span, z.start));
    z.start = s;
    z.end = s + span;
  }
  function applyZoom(z, factor, anchor = 0.5, minSpan = 0.15) {
    const oldSpan = z.end - z.start;
    const nextSpan = Math.max(minSpan, Math.min(1, oldSpan * factor));
    const center = z.start + oldSpan * anchor;
    z.start = center - nextSpan * anchor;
    z.end = z.start + nextSpan;
    clampWindow(z, minSpan);
  }
  function bindZoomPan(el, z, redraw, minSpan = 0.15) {
    if (!el || el.dataset.zoomBound === '1') return;
    el.dataset.zoomBound = '1';
    el.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) < 1 && Math.abs(e.deltaX) < 1) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchor = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / Math.max(rect.width, 1)));
      if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
        const factor = e.deltaY > 0 ? 1.22 : 0.82;
        applyZoom(z, factor, anchor, minSpan);
      } else {
        const shift = (e.deltaX / Math.max(rect.width, 1)) * (z.end - z.start);
        z.start += shift;
        z.end += shift;
        clampWindow(z, minSpan);
      }
      redraw();
    }, { passive: false });
    let dragX = null;
    let dragStart = 0;
    let dragEnd = 1;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (z.end - z.start) >= 0.999) return;
      dragX = e.clientX;
      dragStart = z.start;
      dragEnd = z.end;
      el.classList.add('dragging');
      el.setPointerCapture?.(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (dragX == null) return;
      const rect = el.getBoundingClientRect();
      const dxFrac = -((e.clientX - dragX) / Math.max(rect.width, 1)) * (dragEnd - dragStart);
      z.start = dragStart + dxFrac;
      z.end = dragEnd + dxFrac;
      clampWindow(z, minSpan);
      redraw();
    });
    const endDrag = () => {
      if (dragX == null) return;
      dragX = null;
      el.classList.remove('dragging');
    };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }
  function zoomTrend(action) {
    if (!trendZoom.lastView) return;
    if (action === 'reset') { trendZoom.start = 0; trendZoom.end = 1; }
    else if (action === 'in') applyZoom(trendZoom, 0.7, 0.5, 0.2);
    else if (action === 'out') applyZoom(trendZoom, 1.4, 0.5, 0.2);
    drawTrend(trendZoom.lastView);
  }
  function zoomFans(action) {
    if (!fanZoom.lastO) return;
    if (action === 'reset') { fanZoom.start = 0; fanZoom.end = 1; }
    else if (action === 'in') applyZoom(fanZoom, 0.7, 0.5, 0.15);
    else if (action === 'out') applyZoom(fanZoom, 1.4, 0.5, 0.15);
    drawMatrix(fanZoom.lastO, fanZoom.lastOpts || {});
  }
  function resetTrendZoom() {
    trendZoom.start = 0;
    trendZoom.end = 1;
  }

  function drawTrend(view) {
    const el = document.querySelector('#c-trend');
    if (!el) return;
    trendZoom.lastView = view;
    const full = view.trend || [];
    const width = el.clientWidth, height = el.clientHeight || 220;
    if (!full.length || width < 60) { el.innerHTML = ''; return; }
    const totalImp = full.reduce((s, d) => s + (d.impressions || 0), 0);
    const totalPosts = full.reduce((s, d) => s + (d.posts || 0), 0);
    if (totalImp === 0 && totalPosts === 0) {
      el.innerHTML = '<div class="empty" style="height:180px">这个周期还没有发帖记录</div>';
      return;
    }
    bindZoomPan(el, trendZoom, () => drawTrend(trendZoom.lastView), Math.min(1, Math.max(0.18, 3 / Math.max(full.length, 3))));
    const startIdx = Math.max(0, Math.min(full.length - 1, Math.floor(trendZoom.start * full.length)));
    const endIdx = Math.max(startIdx + 1, Math.min(full.length, Math.ceil(trendZoom.end * full.length)));
    const data = full.slice(startIdx, endIdx);
    const isZoomed = startIdx > 0 || endIdx < full.length;

    const peak = niceScale(Math.max(...data.map(d => d.impressions || 0), 1));
    const left = 48, right = 14, top = 22, bottom = 26;
    const plotW = width - left - right, plotH = height - top - bottom;
    const stepX = plotW / data.length;
    const barW = Math.max(4, Math.min(30, stepX * 0.62));
    const Y = (v) => top + plotH - (v / peak) * plotH;
    const labelEvery = data.length > 14 ? Math.ceil(data.length / 7) : 1;
    let svg = `<svg width="${width}" height="${height}">`;
    for (const tick of [0, peak / 2, peak]) {
      svg += `<line x1="${left}" x2="${width - right}" y1="${Y(tick).toFixed(1)}" y2="${Y(tick).toFixed(1)}" stroke="rgba(0,0,0,.07)"/>`;
      svg += `<text x="${left - 6}" y="${(Y(tick) + 4).toFixed(1)}" text-anchor="end" style="font-size:11px;fill:var(--t3)">${esc(shortNum(tick))}</text>`;
    }
    if (isZoomed) {
      svg += `<text x="${width - right}" y="12" text-anchor="end" style="font-size:10.5px;fill:var(--accent)">缩放窗口：${esc(data[0].label)} ~ ${esc(data[data.length - 1].label)}（拖动平移）</text>`;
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
      if (item.posts > 0 && data.length <= 12) {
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
  function drawMatrix(O, opts = {}) {
    fanZoom.lastO = O;
    fanZoom.lastOpts = opts;
    const el = document.querySelector('#c-matrix');
    const legEl = document.querySelector('#fan-leg');
    if (!el) return;
    const fanMode = ['delta', 'log', 'linear'].includes(opts.fanMode) ? opts.fanMode : 'delta';
    const hidden = opts.fanHidden instanceof Set ? opts.fanHidden : new Set();
    const colors = ['#4f46e5', '#16a34a', '#0071e3', '#d97706', '#d70015', '#0f766e', '#db2777', '#7c3aed', '#0891b2'];
    const view = viewOf(O, opts.range || '7d');
    const seriesRows = (O.matrixViews?.['7d']?.rows || O.matrix || view.rows || []).filter(r => r.list !== 'benchmark');
    const allSeries = seriesRows.map((row, idx) => {
      const pts = (row.series || [])
        .map(point => [Date.parse(point.at), point.followers])
        .filter(point => Number.isFinite(point[0]) && point[1] != null)
        .sort((a, b) => a[0] - b[0]);
      const base = pts.length ? pts[0][1] : 0;
      const last = pts.length ? pts[pts.length - 1][1] : 0;
      return {
        handle: row.identity,
        name: accountTitle(row),
        color: colors[idx % colors.length],
        pts,
        base,
        last,
        net: last - base,
      };
    }).filter(row => row.pts.length >= 2);

    const width = el.clientWidth, height = el.clientHeight || 240;
    const allPts = allSeries.flatMap(r => r.pts);
    const fullMinT = allPts.length ? Math.min(...allPts.map(p => p[0])) : 0;
    const fullMaxT = allPts.length ? Math.max(...allPts.map(p => p[0])) : 0;
    const span = fullMaxT - fullMinT;
    const wrap = document.querySelector('#sec-followers');
    if (!allSeries.length || width < 60 || span < 600e3) {
      el.innerHTML = '';
      if (legEl) legEl.innerHTML = '';
      if (wrap) wrap.style.display = 'none';
      return;
    }
    if (wrap) wrap.style.display = '';

    // 底部可点击开关的清晰图例（同时展示当前总粉丝与净增数）
    if (legEl) {
      legEl.innerHTML = allSeries.map(s => {
        const isOff = hidden.has(s.handle);
        const netTxt = s.net > 0 ? `+${s.net}` : String(s.net);
        const sub = `${Number(s.last).toLocaleString('zh-CN')} 粉 (${netTxt})`;
        return `<button class="leg-pill ${isOff ? 'off' : ''}" type="button" data-fan-toggle="${esc(s.handle)}" title="点击隐藏或显示该账号"><i style="background:${s.color}"></i><b>${esc(s.name)}</b><span style="color:var(--t2)">${esc(sub)}</span></button>`;
      }).join('');
    }

    bindZoomPan(el, fanZoom, () => drawMatrix(fanZoom.lastO, fanZoom.lastOpts || {}), 0.12);
    const active = allSeries.filter(s => !hidden.has(s.handle));
    if (!active.length) {
      el.innerHTML = '<div class="empty" style="height:200px">已隐藏全部账号，点击下方图例即可恢复显示</div>';
      return;
    }
    const winT0 = fullMinT + span * fanZoom.start;
    const winT1 = Math.max(winT0 + 60e3, fullMinT + span * fanZoom.end);
    const isZoomed = fanZoom.start > 0.001 || fanZoom.end < 0.999;

    // 过滤/插值到当前时间窗口并计算不同模式的纵轴值
    const mapped = active.map(s => {
      const inPts = s.pts.filter(p => p[0] >= winT0 && p[0] <= winT1);
      const usePts = inPts.length >= 2 ? inPts : s.pts;
      const baseInWin = usePts[0][1];
      const vals = usePts.map(([t, v]) => {
        const yVal = fanMode === 'delta' ? (v - baseInWin) : (fanMode === 'log' ? Math.log10(Math.max(0, v) + 1) : v);
        return { t, raw: v, delta: v - baseInWin, yVal };
      });
      return { ...s, vals };
    });

    const yVals = mapped.flatMap(s => s.vals.map(p => p.yVal));
    let yMin = Math.min(...yVals);
    let yMax = Math.max(...yVals);
    if (fanMode === 'delta') {
      yMin = Math.min(0, yMin);
      yMax = Math.max(1, yMax);
    } else if (fanMode === 'linear') {
      const pad = Math.max(1, Math.round((yMax - yMin) * 0.15));
      yMin = Math.max(0, yMin - pad);
      yMax = yMax + pad;
    } else {
      yMin = 0;
      yMax = Math.max(1, yMax * 1.08);
    }
    const ySpan = Math.max(1e-6, yMax - yMin);

    const left = 54, right = 18, top = 20, bottom = 26;
    const plotW = width - left - right, plotH = height - top - bottom;
    const X = (t) => left + Math.max(0, Math.min(1, (t - winT0) / (winT1 - winT0))) * plotW;
    const Y = (v) => top + plotH - ((v - yMin) / ySpan) * plotH;

    const fmtTick = (v) => {
      if (fanMode === 'log') {
        const real = Math.round(Math.pow(10, v) - 1);
        return real >= 10000 ? `${(real / 10000).toFixed(1)}万` : String(Math.max(0, real));
      }
      if (fanMode === 'delta') return `${v > 0 ? '+' : ''}${Math.round(v)}`;
      return v >= 10000 ? `${(v / 10000).toFixed(1)}万` : String(Math.round(v));
    };

    let svg = `<svg width="${width}" height="${height}">`;
    for (const tick of [yMin, yMin + ySpan / 2, yMax]) {
      svg += `<line x1="${left}" x2="${width - right}" y1="${Y(tick).toFixed(1)}" y2="${Y(tick).toFixed(1)}" stroke="rgba(0,0,0,.07)"/>`;
      svg += `<text x="${left - 6}" y="${(Y(tick) + 4).toFixed(1)}" text-anchor="end" style="font-size:11px;fill:var(--t3)">${esc(fmtTick(tick))}</text>`;
    }
    if (fanMode === 'delta' && yMin < 0 && yMax > 0) {
      svg += `<line x1="${left}" x2="${width - right}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" stroke="rgba(0,0,0,.22)" stroke-dasharray="4 3"/>`;
    }
    if (isZoomed) {
      svg += `<text x="${width - right}" y="12" text-anchor="end" style="font-size:10.5px;fill:var(--accent)">缩放窗口：${esc(when(new Date(winT0).toISOString()))} ~ ${esc(when(new Date(winT1).toISOString()))}</text>`;
    }
    // 底部时间刻度（起/中/止）
    for (const [frac, anchor] of [[0, 'start'], [0.5, 'middle'], [1, 'end']]) {
      const t = winT0 + (winT1 - winT0) * frac;
      svg += `<text x="${(left + plotW * frac).toFixed(1)}" y="${height - 8}" text-anchor="${anchor}" style="font-size:11px;fill:var(--t3)">${esc(when(new Date(t).toISOString()))}</text>`;
    }
    for (const s of mapped) {
      const poly = s.vals.map(p => `${X(p.t).toFixed(1)},${Y(p.yVal).toFixed(1)}`).join(' ');
      svg += `<polyline points="${poly}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" opacity=".9"/>`;
      for (const p of s.vals) {
        const dStr = p.delta >= 0 ? `+${p.delta}` : String(p.delta);
        const tip = `${s.name}\n时间：${when(new Date(p.t).toISOString())}\n当前粉丝：${Number(p.raw).toLocaleString('zh-CN')}（窗口内净增 ${dStr}）`;
        svg += `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p.yVal).toFixed(1)}" r="3.6" fill="${s.color}" stroke="#fff" stroke-width="1.4" data-tip="${esc(tip)}"/>`;
      }
    }
    el.innerHTML = svg + '</svg>';
  }
  function medianOf(values) {
    const sorted = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  function drawPostCharts(posts, baselines = {}, opts = {}) {
    const barEl = document.querySelector('#c-post-bars');
    const quadEl = document.querySelector('#c-post-quad');
    const kindCn = (k) => ({ original: '原创', quote: '引用', self_reply: '串推' }[k] || '帖子');
    if (barEl) {
      const recent = [...posts].slice(0, 20).reverse();
      const width = barEl.clientWidth, height = barEl.clientHeight || 226;
      if (!recent.length || width < 60) {
        barEl.innerHTML = '';
      } else {
        const baselineVals = recent.map(p => baselines[p.postId]).filter(v => typeof v === 'number');
        const peak = niceScale(Math.max(...recent.map(p => p.impressions || 0), ...baselineVals, 1));
        const left = 50, right = 14, top = 26, bottom = 26;
        const plotW = width - left - right, plotH = height - top - bottom;
        const stepX = plotW / recent.length;
        const barW = Math.max(8, Math.min(28, stepX * 0.64));
        const Y = (v) => top + plotH - (v / peak) * plotH;
        const gid = 'pb' + Math.random().toString(36).slice(2, 7);
        const hasViral = recent.some(p => p.viral?.absolute);
        const hasLow = recent.some(p => {
          const b = baselines[p.postId];
          return typeof b === 'number' && b >= 500 && (p.impressions || 0) < b * 0.2;
        });

        let svg = `<svg width="${width}" height="${height}"><defs>
          <linearGradient id="${gid}-norm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f46e5"/><stop offset="1" stop-color="#818cf8" stop-opacity=".62"/></linearGradient>
          <linearGradient id="${gid}-viral" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e11d48"/><stop offset="1" stop-color="#fb7185" stop-opacity=".7"/></linearGradient>
          <linearGradient id="${gid}-low" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d97706"/><stop offset="1" stop-color="#fbbf24" stop-opacity=".65"/></linearGradient>
        </defs>`;
        // 水平网格线（3 档）
        for (const tick of [0, peak / 2, peak]) {
          const ty = Y(tick);
          svg += `<line x1="${left}" x2="${width - right}" y1="${ty.toFixed(1)}" y2="${ty.toFixed(1)}" stroke="rgba(0,0,0,.07)"/>`;
          svg += `<text x="${left - 7}" y="${(ty + 4).toFixed(1)}" text-anchor="end" style="font-size:11px;fill:var(--t3);font-variant-numeric:tabular-nums">${esc(shortNum(tick))}</text>`;
        }
        // 顶部精炼图例
        const legends = [];
        if (baselineVals.length >= 2) legends.push(`<tspan fill="#ea580c">--- 滚动中位基线</tspan>`);
        if (hasViral) legends.push(`<tspan fill="#e11d48">● 爆款(&gt;20万)</tspan>`);
        if (hasLow) legends.push(`<tspan fill="#d97706">● 低于基线20%</tspan>`);
        if (legends.length) {
          svg += `<text x="${width - right}" y="13" text-anchor="end" style="font-size:10.5px">${legends.join('<tspan fill="var(--t3)">  ·  </tspan>')}</text>`;
        }

        const linePts = [];
        const baseDots = [];
        let peakIdx = -1;
        let peakVal = -1;
        recent.forEach((p, i) => {
          const v = p.impressions || 0;
          if (v > peakVal) { peakVal = v; peakIdx = i; }
        });

        // 智能去重横轴日期：同一天多帖只标一次，且避免标签重叠
        const minLabelGap = 44;
        let lastLabelX = -999;
        let lastLabelDay = '';

        recent.forEach((post, index) => {
          const cx = left + stepX * index + stepX / 2;
          const val = post.impressions || 0;
          const h = Math.max(val > 0 ? 3 : 0, top + plotH - Y(val));
          const base = baselines[post.postId];
          const hasBase = typeof base === 'number' && Number.isFinite(base);
          if (hasBase) {
            const by = Y(base);
            linePts.push(`${cx.toFixed(1)},${by.toFixed(1)}`);
            baseDots.push({ x: cx, y: by });
          }
          const isViral = post.viral?.absolute === true;
          const isLow = !isViral && hasBase && base >= 500 && val < base * 0.2;
          const gradId = isViral ? `${gid}-viral` : (isLow ? `${gid}-low` : `${gid}-norm`);
          const ratioStr = hasBase && base > 0 ? `（滚动中位 ${base.toLocaleString('zh-CN')} · ${(val / base).toFixed(2)}x）` : '';
          const tipLines = [
            `${post.createdAt ? when(post.createdAt) : '未知时间'} · ${kindCn(post.kind)}${isViral ? ' · 爆款' : (isLow ? ' · 低于基线' : '')}`,
            `浏览：${val.toLocaleString('zh-CN')}${ratioStr}`,
            `互动率：${post.engagementRate == null ? '未获取' : `${post.engagementRate}%`}${post.bookmarkPermille == null ? '' : ` · 藏 ${Number(post.bookmarkPermille).toFixed(2)}‰`}${post.deepShare == null ? '' : ` · 深互 ${post.deepShare}%`}`,
            `赞 ${post.likes ?? '–'} · 转 ${post.reposts ?? '–'} · 评 ${post.replies ?? '–'} · 藏 ${post.bookmarks ?? '–'}`,
            (post.text || '').replace(/\s+/g, ' ').slice(0, 42) || '无正文',
            '点击查看单帖曲线详情',
          ];
          const detailHref = `#/post/${encodeURIComponent(post.postId)}`;
          const bx = cx - barW / 2;
          const byTop = top + plotH - h;
          const rr = Math.min(4.5, h, barW / 2);

          svg += `<g class="post-col"><a href="${detailHref}">`;
          svg += `<rect class="post-bg" x="${(left + stepX * index).toFixed(1)}" y="${top}" width="${stepX.toFixed(1)}" height="${plotH}" rx="4" data-tip="${esc(tipLines.join('\n'))}"/>`;
          if (h > 0) {
            svg += `<path class="post-bar" d="M${bx.toFixed(1)},${(top + plotH).toFixed(1)} V${(byTop + rr).toFixed(1)} q0,${-rr} ${rr},${-rr} h${(barW - 2 * rr).toFixed(1)} q${rr},0 ${rr},${rr} V${(top + plotH).toFixed(1)} Z" fill="url(#${gradId})" opacity=".9" pointer-events="none"/>`;
          }
          if (index === peakIdx && val > 0) {
            const labelY = Math.max(top + 10, byTop - 5);
            svg += `<text x="${cx.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" style="font-size:10.5px;font-weight:600;fill:var(--t1)" pointer-events="none">${esc(shortNum(val))}</text>`;
          }
          svg += '</a>';

          const day = dayShort(post.createdAt);
          const isLast = index === recent.length - 1;
          const canPrint = day && (
            (day !== lastLabelDay && cx - lastLabelX >= minLabelGap)
            || (isLast && day !== lastLabelDay && cx - lastLabelX >= 28)
          );
          if (canPrint) {
            svg += `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="${isLast ? 'end' : 'middle'}" style="font-size:11px;fill:var(--t3)">${esc(day)}</text>`;
            lastLabelX = cx;
            lastLabelDay = day;
          }
          svg += '</g>';
        });

        if (linePts.length >= 2) {
          svg += `<polyline points="${linePts.join(' ')}" fill="none" stroke="#ea580c" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round" pointer-events="none"/>`;
          for (const d of baseDots) {
            svg += `<circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="2.4" fill="#fff" stroke="#ea580c" stroke-width="1.6" pointer-events="none"/>`;
          }
        }
        barEl.innerHTML = svg + '</svg>';
      }
    }

    if (quadEl) {
      const pts = posts.filter(p => p.impressions != null && p.engagementRate != null);
      const width = quadEl.clientWidth, height = quadEl.clientHeight || 226;
      if (pts.length < 2 || width < 60) {
        quadEl.innerHTML = pts.length ? '' : '<div class="empty" style="height:180px">暂无可对比帖子</div>';
        return;
      }
      const scale = opts.quadScale === 'linear' ? 'linear' : 'sqrt';
      const maxX = niceScale(Math.max(...pts.map(p => p.impressions), 10));
      const maxY = niceScale(Math.max(...pts.map(p => p.engagementRate), 2));
      const medX = medianOf(pts.map(p => p.impressions));
      const medY = medianOf(pts.map(p => p.engagementRate));
      const left = 44, right = 18, top = 22, bottom = 28;
      const plotW = width - left - right, plotH = height - top - bottom;
      const normX = (v) => {
        const clamped = Math.max(0, Math.min(maxX, v));
        return scale === 'sqrt' ? Math.sqrt(clamped) / Math.sqrt(maxX) : clamped / maxX;
      };
      const X = (v) => left + normX(v) * plotW;
      const Y = (v) => top + plotH - Math.min(1, Math.max(0, v) / maxY) * plotH;
      const mx = X(medX), my = Y(medY);

      // 收藏/深互动量映射到气泡半径（4.8px ~ 8.5px）
      const deepMetric = (p) => (Number(p.bookmarks) || 0) + (Number(p.reposts) || 0) + (Number(p.replies) || 0);
      const maxDeep = Math.max(...pts.map(deepMetric), 1);
      const radiusOf = (p) => {
        const ratio = Math.sqrt(deepMetric(p) / maxDeep);
        return Math.round((4.8 + ratio * 3.5) * 10) / 10;
      };

      let svg = `<svg width="${width}" height="${height}">`;
      // 四象限柔和语义底色
      svg += `<rect x="${left}" y="${top}" width="${Math.max(0, mx - left).toFixed(1)}" height="${Math.max(0, my - top).toFixed(1)}" fill="rgba(0,113,227,.045)"/>`;
      svg += `<rect x="${mx.toFixed(1)}" y="${top}" width="${Math.max(0, left + plotW - mx).toFixed(1)}" height="${Math.max(0, my - top).toFixed(1)}" fill="rgba(22,163,74,.055)"/>`;
      svg += `<rect x="${left}" y="${my.toFixed(1)}" width="${Math.max(0, mx - left).toFixed(1)}" height="${Math.max(0, top + plotH - my).toFixed(1)}" fill="rgba(100,116,139,.035)"/>`;
      svg += `<rect x="${mx.toFixed(1)}" y="${my.toFixed(1)}" width="${Math.max(0, left + plotW - mx).toFixed(1)}" height="${Math.max(0, top + plotH - my).toFixed(1)}" fill="rgba(217,119,6,.045)"/>`;
      svg += `<rect x="${left}" y="${top}" width="${plotW}" height="${plotH}" fill="none" stroke="rgba(0,0,0,.09)" rx="4"/>`;

      // 中位虚线
      svg += `<line x1="${mx.toFixed(1)}" x2="${mx.toFixed(1)}" y1="${top}" y2="${top + plotH}" stroke="rgba(15,23,42,.24)" stroke-dasharray="4 4"/>`;
      svg += `<line x1="${left}" x2="${left + plotW}" y1="${my.toFixed(1)}" y2="${my.toFixed(1)}" stroke="rgba(15,23,42,.24)" stroke-dasharray="4 4"/>`;

      // 中位线数值直标
      const medXLabelX = Math.max(left + 32, Math.min(left + plotW - 32, mx));
      svg += `<text x="${medXLabelX.toFixed(1)}" y="${top - 6}" text-anchor="middle" style="font-size:10px;font-weight:600;fill:var(--t2)">中位 ${esc(shortNum(medX))}</text>`;
      const medYLabelY = Math.max(top + 24, Math.min(top + plotH - 18, my - 4));
      svg += `<text x="${left + plotW - 5}" y="${medYLabelY.toFixed(1)}" text-anchor="end" style="font-size:10px;font-weight:600;fill:var(--t2)">中位 ${esc(medY.toFixed(1))}%</text>`;

      // Y 轴刻度（0% / 中档 / maxY%）
      for (const yTick of [0, maxY / 2, maxY]) {
        svg += `<text x="${left - 6}" y="${(Y(yTick) + 4).toFixed(1)}" text-anchor="end" style="font-size:11px;fill:var(--t3);font-variant-numeric:tabular-nums">${esc(Number(yTick.toFixed(1)))}%</text>`;
      }
      // X 轴刻度（0 / 视觉中点反算值 / maxX）
      const midXVal = scale === 'sqrt' ? Math.round(maxX * 0.25) : Math.round(maxX * 0.5);
      svg += `<text x="${left}" y="${height - 8}" text-anchor="start" style="font-size:11px;fill:var(--t3)">0</text>`;
      svg += `<text x="${X(midXVal).toFixed(1)}" y="${height - 8}" text-anchor="middle" style="font-size:11px;fill:var(--t3)">${esc(shortNum(midXVal))}</text>`;
      svg += `<text x="${left + plotW}" y="${height - 8}" text-anchor="end" style="font-size:11px;fill:var(--t3)">浏览 ${esc(shortNum(maxX))}${scale === 'sqrt' ? ' (展开)' : ''}</text>`;

      // 四象限完整语义标签
      svg += `<text x="${left + plotW - 6}" y="${top + 14}" text-anchor="end" style="font-size:10px;font-weight:600;fill:#15803d">高播高互 · 爆款模板</text>`;
      svg += `<text x="${left + 6}" y="${top + 14}" text-anchor="start" style="font-size:10px;font-weight:600;fill:#0369a1">低播高互 · 潜力待推</text>`;
      svg += `<text x="${left + plotW - 6}" y="${top + plotH - 6}" text-anchor="end" style="font-size:10px;font-weight:500;fill:#b45309">高播低互 · 缺互动钩子</text>`;
      svg += `<text x="${left + 6}" y="${top + plotH - 6}" text-anchor="start" style="font-size:10px;font-weight:500;fill:#64748b">双低 · 待复盘</text>`;

      // 气泡绘制（先画大气泡再画小气泡，防止小点被遮挡）
      const sortedPts = [...pts].sort((a, b) => radiusOf(b) - radiusOf(a));
      for (const p of sortedPts) {
        const hiX = p.impressions >= medX;
        const hiY = p.engagementRate >= medY;
        const quadName = hiX && hiY ? '高播高互 · 爆款模板' : (!hiX && hiY ? '低播高互 · 潜力待推' : (hiX && !hiY ? '高播低互 · 缺互动钩子' : '双低 · 待复盘'));
        const color = hiX && hiY ? '#16a34a' : (!hiX && hiY ? '#0071e3' : (hiX && !hiY ? '#d97706' : '#64748b'));
        const px = X(p.impressions);
        const py = Y(p.engagementRate);
        const r = radiusOf(p);
        const tipLines = [
          `【${quadName}】`,
          `${p.createdAt ? when(p.createdAt) : '未知时间'} · ${kindCn(p.kind)}${p.viral?.absolute ? ' · 爆款' : ''}`,
          `浏览：${p.impressions.toLocaleString('zh-CN')} · 互动率：${p.engagementRate}%`,
          `藏 ${p.bookmarkPermille == null ? '未获取' : `${Number(p.bookmarkPermille).toFixed(2)}‰`} · 深互动 ${p.deepShare == null ? '未获取' : `${p.deepShare}%`}（藏 ${p.bookmarks ?? '–'} · 转 ${p.reposts ?? '–'} · 评 ${p.replies ?? '–'}）`,
          (p.text || '').replace(/\s+/g, ' ').slice(0, 42) || '无正文',
          '点击查看单帖曲线详情',
        ];
        const detailHref = `#/post/${encodeURIComponent(p.postId)}`;

        svg += `<g class="quad-pt">`;
        // hover 十字定位线
        svg += `<line class="quad-cross" x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${top}" y2="${top + plotH}" stroke="${color}" stroke-opacity=".45" stroke-dasharray="3 3"/>`;
        svg += `<line class="quad-cross" x1="${left}" x2="${left + plotW}" y1="${py.toFixed(1)}" y2="${py.toFixed(1)}" stroke="${color}" stroke-opacity=".45" stroke-dasharray="3 3"/>`;
        svg += `<a href="${detailHref}">`;
        svg += `<circle class="quad-halo" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${(r + (p.viral?.absolute ? 5 : 3.2)).toFixed(1)}" fill="${color}" pointer-events="none"/>`;
        svg += `<circle class="quad-dot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" stroke="#fff" stroke-width="1.6" pointer-events="none"/>`;
        svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="12" fill="transparent" data-tip="${esc(tipLines.join('\n'))}"/>`;
        svg += '</a></g>';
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
      : `<span class="kpi-delta left">已完成 ${esc(pctNum.toFixed(1))}% · 还差 ${esc(Number(kpi.remaining || 0).toLocaleString('zh-CN'))} · 剩余日均需 ${esc(Number(kpi.dailyNeeded || 0).toLocaleString('zh-CN'))}</span>`;
    return `<div class="panel kpi-card"${compact ? ' style="padding:12px 16px"' : ''}>
      <div class="kpi-head">
        <h3>月度曝光 KPI</h3>
        <div class="kpi-meta"><span>${esc(period)}</span><span>${esc(dayMeta)}</span><a href="#/system" style="color:var(--accent)">调整目标</a></div>
      </div>
      <div class="kpi-nums">
        <div class="kpi-big">${esc(Number(kpi.actual || 0).toLocaleString('zh-CN'))}<small>/ 目标 ${esc(Number(kpi.target || 0).toLocaleString('zh-CN'))}</small></div>
        ${statusText}
      </div>
      <div class="kpi-bar ${done ? 'done' : ''}"><i style="width:${barW.toFixed(1)}%"></i></div>
    </div>`;
  }
  function renderKpiTile(kpi) {
    if (!kpi) return '';
    const period = `${String(kpi.periodStart || '').slice(5)} ~ ${String(kpi.periodEnd || '').slice(5)}`;
    const dayMeta = `第 ${kpi.daysElapsed || 1}/${kpi.daysTotal || 30} 天 · 每月 ${kpi.cycleStartDay || 1} 号起算`;
    if (!kpi.configured) {
      const tip = `本月周期：${period}（${dayMeta}）\n当前累计曝光：${Number(kpi.actual || 0).toLocaleString('zh-CN')}（${kpi.postCount || 0} 帖）`;
      return `<div class="panel tile tile-kpi accent-green" data-tip="${esc(tip)}">
        <a class="kpi-edit" href="#/system">设置目标</a>
        <div class="lab">本月曝光 KPI</div>
        <div class="val">${esc(Number(kpi.actual || 0).toLocaleString('zh-CN'))}</div>
        <div class="dl"><span class="sub-pills"><span class="mpill">本周期 ${kpi.postCount || 0} 帖</span><span class="mpill">未设目标</span></span></div>
      </div>`;
    }
    const pctNum = Number(kpi.pct || 0);
    const barW = Math.min(100, Math.max(pctNum > 0 ? 2 : 0, pctNum));
    const done = kpi.exceeded > 0 || kpi.remaining === 0;
    const tip = [
      `本月周期：${period}（${dayMeta}）`,
      `当前累计：${Number(kpi.actual || 0).toLocaleString('zh-CN')} / 目标 ${Number(kpi.target || 0).toLocaleString('zh-CN')}`,
      done
        ? `已超额完成 +${Number(kpi.exceeded || 0).toLocaleString('zh-CN')}（${pctNum.toFixed(1)}%）`
        : `已完成 ${pctNum.toFixed(1)}% · 还差 ${Number(kpi.remaining || 0).toLocaleString('zh-CN')} · 日均需 ${Number(kpi.dailyNeeded || 0).toLocaleString('zh-CN')}`,
    ].join('\n');
    const pillA = done
      ? `<span class="mpill ok">达标 ${esc(pctNum.toFixed(1))}%</span>`
      : `<span class="mpill warn">${esc(pctNum.toFixed(1))}%</span>`;
    const pillB = done
      ? `<span class="mpill">目标 ${esc(shortNum(kpi.target))}</span>`
      : `<span class="mpill">日均需 ${esc(shortNum(kpi.dailyNeeded))}</span>`;
    return `<div class="panel tile tile-kpi accent-green" data-tip="${esc(tip)}">
      <a class="kpi-edit" href="#/system">调整</a>
      <div class="lab">本月曝光 KPI</div>
      <div class="val">${esc(Number(kpi.actual || 0).toLocaleString('zh-CN'))}</div>
      <div class="dl">
        <div class="kpi-mini-bar ${done ? 'done' : ''}"><i style="width:${barW.toFixed(1)}%"></i></div>
        <span class="sub-pills">${pillA}${pillB}</span>
      </div>
    </div>`;
  }
  function rankBadge(idx) {
    if (idx === 0) return '<span class="rank-badge r1" title="冠军">1</span>';
    if (idx === 1) return '<span class="rank-badge r2" title="亚军">2</span>';
    if (idx === 2) return '<span class="rank-badge r3" title="季军">3</span>';
    return `<span class="rank-badge">${idx + 1}</span>`;
  }
  function screen(O, opts = {}) {
    const range = ['1d', '7d', '14d', '30d'].includes(opts.range) ? opts.range : '7d';
    const vCur = viewOf(O, range);
    const v30 = viewOf(O, '30d');
    const myCur = (vCur.rows || []).filter(r => r.list !== 'benchmark');
    const my30Map = new Map((v30.rows || []).filter(r => r.list !== 'benchmark').map(r => [r.identity, r]));
    const sumCur = vCur.summary || {};
    const sum30 = v30.summary || {};
    const label = vCur.label || '近 7 天';

    if (!myCur.length) {
      return `<div class="panel"><div class="site-off empty" style="height:36vh">还没有观察账号。</div></div>`;
    }

    const latestDataMs = myCur.reduce((m, r) => {
      const t = Date.parse(r.dataTime || r.lastSuccess || '');
      return Number.isFinite(t) && t > m ? t : m;
    }, 0);
    const lastRun = (O.runs || [])[0] || null;
    const lastRunMs = Date.parse(lastRun?.finished_at || lastRun?.started_at || '');
    const updateMs = Math.max(latestDataMs || 0, Number.isFinite(lastRunMs) ? lastRunMs : 0);
    const updateIso = updateMs ? new Date(updateMs).toISOString() : '';
    const isSyncing = Boolean(O.ops?.running);
    const ageHours = updateMs ? (Date.now() - updateMs) / 3600e3 : Infinity;
    const freshCls = isSyncing ? 'mid' : (!updateMs ? 'warn' : (lastRun?.status === 'failed' ? 'bad' : (ageHours <= 6 ? 'ok' : (ageHours <= 18 ? 'mid' : 'warn'))));
    const freshText = isSyncing
      ? '后台正在采集最新数据…'
      : (updateIso ? `最近更新 ${when(updateIso)}（${ago(updateIso)}）` : '尚未采集数据');
    const sched = O.syncSchedule || { matrix: ['09:30', '21:30'], benchmark: ['10:00'] };
    const schedLine = `每日自动定时采集：矩阵 ${(sched.matrix || []).join(' / ') || '未设'}${sched.benchmark?.length ? ` · 对标 ${sched.benchmark.join(' / ')}` : ''}（上海时间）`;
    const freshTip = [
      updateIso ? `数据更新时间：${when(updateIso)}（${ago(updateIso)}）` : '尚未完成首次数据采集',
      lastRun ? `最近任务状态：${lastRun.status === 'ok' ? '成功' : (lastRun.status === 'partial' ? '部分完成' : lastRun.status)}${lastRun.posts_kept != null ? ` · 入库 ${lastRun.posts_kept} 帖` : ''}` : '',
      schedLine,
      '点击右侧「刷新数据」可随时手动触发最新采集（系统页可自定义定时时段）',
    ].filter(Boolean).join('\n');
    const freshIndicator = isSyncing
      ? `<span class="fresh-pill" data-tip="${esc(freshTip)}"><span class="spin-dot" style="width:11px;height:11px"></span><span>${esc(freshText)}</span></span>`
      : `<span class="fresh-pill" data-tip="${esc(freshTip)}"><i class="fresh-dot ${freshCls}"></i><span>${esc(freshText)}</span></span>`;
    const refreshBtn = `<button class="btn" type="button" data-ops-sync="matrix" ${isSyncing ? 'disabled' : ''} style="padding:4px 12px;font-size:12px">${isSyncing ? '采集中…' : '↻ 刷新数据'}</button>`;
    const rangeTabs = `<div class="ctabs" style="margin:0">${[['1d', '当天'], ['7d', '近 7 天'], ['14d', '近 14 天'], ['30d', '近 30 天']].map(([k, t]) => `<button class="ct ${range === k ? 'on' : ''}" type="button" data-screen-range="${k}">${t}</button>`).join('')}</div>`;
    const rangeBar = `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin:0 0 12px">${rangeTabs}<div class="fresh-bar">${freshIndicator}${refreshBtn}</div></div>`;

    const ratePills = [
      sumCur.engagementRate == null ? '' : `<span class="mpill">互动 ${esc(sumCur.engagementRate)}%</span>`,
      sumCur.bookmarkPermille == null ? '' : `<span class="mpill">藏 ${esc(Number(sumCur.bookmarkPermille).toFixed(2))}‰</span>`,
      sumCur.deepShare == null ? '' : `<span class="mpill">深互 ${esc(sumCur.deepShare)}%</span>`,
    ].filter(Boolean).join('');
    const postMom = sumCur.mom ? momBadge(sumCur.mom.postsPct, sumCur.mom.prevLabel, sumCur.mom.postsDelta, sumCur.mom.prevPosts) : '';
    const impMom = sumCur.mom ? momBadge(sumCur.mom.impressionsPct, sumCur.mom.prevLabel, sumCur.mom.impressionsDelta, sumCur.mom.prevImpressions) : '';
    const fanSub = `<span class="sub-pills"><span class="mpill">${myCur.length} 个号</span>${sumCur.anomalyCount ? `<span class="mpill warn">${sumCur.anomalyCount} 异常</span>` : '<span class="mpill ok">全正常</span>'}</span>`;
    const postSub = [postMom, range !== '30d' ? `<span class="mpill">30 天 ${num(sum30.posts)} 帖</span>` : ''].filter(Boolean).map(s => `<div>${s}</div>`).join('');
    const impSub = [impMom, ratePills ? `<div class="sub-pills">${ratePills}</div>` : ''].filter(Boolean).map(s => `<div>${s}</div>`).join('');
    const kpiTile = O.kpi
      ? renderKpiTile(O.kpi)
      : tile('近 30 天浏览', num(sum30.impressions), sumCur.anomalyCount ? `<span class="mpill warn">${sumCur.anomalyCount} 异常</span>` : '<span class="mpill ok">状态平稳</span>', 'accent-green');
    const cards = `<div class="grid g4">${tile('总粉丝', num(sumCur.followers), fanSub, 'accent-blue')}${tile(`${label}发帖`, num(sumCur.posts), postSub, 'accent-indigo')}${tile(`${label}浏览`, num(sumCur.impressions), impSub, 'accent-amber')}${kpiTile}</div>`;

    // 异常雷达（可上下滑动，容纳任意多账号）
    const flagged = myCur.filter(r => (r.anomalies || []).length || (r.gap && r.gap !== '养号中'));
    const radarHtml = flagged.length
      ? flagged.map(r => `<div class="radar-item"><a href="#/posts/${encodeURIComponent(r.identity)}"><b>${esc(accountTitle(r))}</b></a>${anomalyChips(r.anomalies, r.gap)}</div>`).join('')
      : '<div class="empty" style="height:180px">目前无异常提醒</div>';

    // 内容排行榜（联动大屏周期，隐藏前缀账号名完整展示正文与 EP 集数，🥇🥈🥉 可滑动 Top 15）
    const nowMs = Date.parse(O.now || '') || Date.now();
    const daysMap = { '1d': 1, '7d': 7, '14d': 14, '30d': 30 };
    const cutoffMs = range === '1d'
      ? Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs))}T00:00:00+08:00`)
      : nowMs - (daysMap[range] || 7) * 864e5;
    const periodPosts = (O.posts || [])
      .filter(p => p.list !== 'benchmark' && p.impressions != null && (!p.createdAt || Date.parse(p.createdAt) >= cutoffMs))
      .sort((a, b) => (b.impressions || 0) - (a.impressions || 0))
      .slice(0, 15);
    const cleanBody = (t) => String(t || '').replace(/https?:\/\/t\.co\/\S+/gi, '').trim() || '（无文本正文）';
    const topPostHtml = periodPosts.length
      ? periodPosts.map((p, idx) => {
        const tip = `${p.displayName || `@${p.handle}`} · ${p.createdAt ? when(p.createdAt) : ''}\n${p.text || '（无文本正文）'}\n浏览 ${Number(p.impressions).toLocaleString('zh-CN')} · 赞 ${p.likes ?? 0} · 转 ${p.reposts ?? 0} · 评 ${p.replies ?? 0} · 藏 ${p.bookmarks ?? 0}`;
        return `<a class="rank-item" href="#/post/${encodeURIComponent(p.postId)}" data-tip="${esc(tip)}">${rankBadge(idx)}<span class="rk-txt">${esc(cleanBody(p.text))}</span><span class="rk-val">${esc(shortNum(p.impressions))}</span></a>`;
      }).join('')
      : `<div class="empty" style="height:180px">${esc(label)}暂无推文</div>`;

    // 各账号独立 30 天每日曝光走势卡（统一保底刻度，真实反映量级差距）
    const ordered = [...myCur].sort((a, b) => ((my30Map.get(b.identity)?.impressions || 0) - (my30Map.get(a.identity)?.impressions || 0)));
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
        <div class="sc-card-val">${r30.impressions == null ? (r30.posts === 0 ? '<span style="color:var(--t3);font-size:18px;font-weight:500" data-tip="近 30 天暂无发帖">暂无发帖</span>' : '<span style="color:var(--t3);font-size:18px">未获取</span>') : esc(Number(r30.impressions).toLocaleString('zh-CN'))}</div>
        <div class="sc-card-sub">
          <span>粉丝 <b>${row.followers == null ? '未获取' : esc(Number(row.followers).toLocaleString('zh-CN'))}</b></span>
          <span>30天 <b>${r30.posts ?? 0}</b>帖</span>
          <span>互动 <b>${r30.engagementRate == null ? '–' : `${esc(r30.engagementRate)}%`}</b></span>
        </div>
        <div class="sc-curve" data-curve-handle="${esc(row.identity)}" data-curve-color="${color}"></div>
        <div class="sc-card-ft">
          <span style="display:inline-flex;align-items:center;gap:5px;min-width:0;white-space:nowrap;overflow:hidden">${esc(label)} ${row.impressions == null ? (row.posts === 0 ? '暂无发帖' : '未获取') : esc(shortNum(row.impressions))}${cardMom ? ` ${cardMom}` : ` · ${row.posts ?? 0}帖`}</span>
          <span style="color:var(--accent);flex:none">查看单号 →</span>
        </div>
      </div>`;
    }).join('');

    const trendZoomBar = `<span class="zoom-bar"><button class="zoom-btn" type="button" data-trend-zoom="in" title="放大">+</button><button class="zoom-btn" type="button" data-trend-zoom="out" title="缩小">−</button><button class="zoom-btn" type="button" data-trend-zoom="reset">重置</button></span> · <a href="#/matrix">完整矩阵 →</a>`;

    return `${rangeBar}
      ${cards}
      <div class="sc-row">
        <div class="sc-col">
          ${sec(`${label}浏览趋势`, trendZoomBar)}
          <div class="panel"><div class="chartbox zoom-box" id="c-trend"></div></div>
        </div>
        <div class="sc-col">
          ${sec('异常雷达', flagged.length ? `${flagged.length} 个号需留意` : '全部正常')}
          <div class="panel" style="padding:14px 16px"><div class="radar-list sc-scroll">${radarHtml}</div></div>
        </div>
      </div>
      <div class="sc-row">
        <div class="sc-col">
          ${sec(`${label}曝光构成`, '前 5 账号占比')}
          <div class="panel"><div id="c-donut"></div></div>
        </div>
        <div class="sc-col">
          ${sec(`${label}内容排行榜`, `Top ${periodPosts.length} · 点击看单帖`)}
          <div class="panel" style="padding:14px 16px"><div class="radar-list sc-scroll">${topPostHtml}</div></div>
        </div>
      </div>
      ${sec('账号 30 天每日曝光走势', '同尺比例 · 悬停查看每日曝光')}
      <div class="sc-cards">${accCards}</div>`;
  }
  function drawDonut(view) {
    const el = document.querySelector('#c-donut');
    if (!el) return;
    const label = view.label || '近 7 天';
    const rows = [...(view.rows || [])].filter(r => r.list !== 'benchmark' && (r.impressions || 0) > 0).sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
    const total = rows.reduce((s, r) => s + (r.impressions || 0), 0);
    if (!rows.length || total <= 0) {
      el.innerHTML = `<div class="empty" style="height:180px">${esc(label)}暂无曝光数据</div>`;
      return;
    }
    const palette = ['#4f46e5', '#0071e3', '#16a34a', '#d97706', '#e11d48'];
    const TOP_N = 5;
    const topRows = rows.slice(0, TOP_N);
    const otherRows = rows.slice(TOP_N);
    const slices = topRows.map((row, idx) => ({
      isOther: false,
      rank: idx,
      name: accountTitle(row),
      handle: row.identity,
      val: row.impressions || 0,
      color: palette[idx % palette.length],
      tip: `第 ${idx + 1} 名 · ${accountTitle(row)}（${row.group || '未分组'}）\n${label}曝光：${(row.impressions || 0).toLocaleString('zh-CN')}（占比 ${(((row.impressions || 0) / total) * 100).toFixed(((row.impressions || 0) / total) * 100 >= 10 ? 1 : 2)}%）\n发帖：${row.posts ?? 0} 帖 · 互动率：${row.engagementRate == null ? '未获取' : `${row.engagementRate}%`}`,
    }));
    if (otherRows.length) {
      const otherVal = otherRows.reduce((s, r) => s + (r.impressions || 0), 0);
      const otherPct = ((otherVal / total) * 100).toFixed((otherVal / total) * 100 >= 10 ? 1 : 2);
      const otherLines = [`其余 ${otherRows.length} 个账号合计 ${otherVal.toLocaleString('zh-CN')}（占比 ${otherPct}%）`];
      otherRows.forEach((r, i) => {
        const p = (((r.impressions || 0) / total) * 100).toFixed(2);
        otherLines.push(`#${TOP_N + i + 1} ${accountTitle(r)}：${(r.impressions || 0).toLocaleString('zh-CN')}（${p}% · ${r.posts ?? 0}帖）`);
      });
      slices.push({
        isOther: true,
        rank: TOP_N,
        name: `其他 ${otherRows.length} 个账号`,
        handle: '',
        val: otherVal,
        color: '#94a3b8',
        tip: otherLines.join('\n'),
      });
    }

    const size = 152, cx = 76, cy = 76, r = 54, sw = 20;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    let segs = '';
    const legs = [];
    slices.forEach((s) => {
      const frac = s.val / total;
      const pctStr = (frac * 100).toFixed(frac * 100 >= 10 ? 1 : 2);
      const len = Math.max(frac > 0 ? 1.5 : 0, frac * circ);
      segs += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${s.color}" stroke-width="${sw}" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" data-tip="${esc(s.tip)}"/>`;
      offset += len;
      if (s.isOther) {
        legs.push(`<div class="donut-item donut-other" data-tip="${esc(s.tip)}"><span class="d-l"><i style="background:${s.color}"></i><b style="color:var(--t2)">${esc(s.name)}（悬停查看）</b></span><span class="d-r">${esc(shortNum(s.val))} · <b>${pctStr}%</b></span></div>`);
      } else {
        legs.push(`<a class="donut-item" href="#/posts/${encodeURIComponent(s.handle)}" style="text-decoration:none;color:inherit" data-tip="${esc(s.tip)}"><span class="d-l"><i style="background:${s.color}"></i><b>${esc(s.name)}</b></span><span class="d-r">${esc(shortNum(s.val))} · <b>${pctStr}%</b></span></a>`);
      }
    });
    const svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="flex:none">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(0,0,0,.06)" stroke-width="${sw}"/>
      ${segs}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" style="font-size:15px;font-weight:700;fill:var(--t1)">${esc(shortNum(total))}</text>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" style="font-size:10.5px;fill:var(--t3)">${esc(label)}总曝光</text>
    </svg>`;
    const groups = view.summary?.groups || [];
    const trackStrip = groups.length > 1 ? `<div class="track-strip">${groups.map(g => {
      const gTip = `${g.group} 赛道（${g.accounts} 个号）\n${label}曝光：${(g.impressions || 0).toLocaleString('zh-CN')} · 发帖 ${g.posts ?? 0}\n互动率：${g.engagementRate == null ? '未获取' : `${g.engagementRate}%`} · 深互动：${g.deepShare == null ? '未获取' : `${g.deepShare}%`}`;
      return `<span class="cmp-grp-pill" data-tip="${esc(gTip)}">${groupPill(g.group)} 浏览 ${esc(shortNum(g.impressions || 0))}${g.engagementRate == null ? '' : ` · 互动 ${esc(g.engagementRate)}%`}</span>`;
    }).join('')}</div>` : '';
    el.innerHTML = `<div class="donut-wrap">${svg}<div class="donut-leg">${legs.join('')}</div></div>${trackStrip}`;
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
  function drawScreen(O, opts = {}) {
    const range = ['1d', '7d', '14d', '30d'].includes(opts.range) ? opts.range : '7d';
    const vCur = viewOf(O, range);
    drawTrend(vCur);
    drawDonut(vCur);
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
    const deltaText = pts.length >= 2 ? `采样区间净增 ${pts[pts.length - 1].impressions - pts[0].impressions >= 0 ? '+' : ''}${Number(pts[pts.length - 1].impressions - pts[0].impressions).toLocaleString('zh-CN')} · ${pts.length} 次采样` : '目前仅 1 次采样，后续每轮定时或手动采集追加采样点';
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
  window.Editorial = { matrix, drawMatrix, drawPostCharts, renderTimeSlotMatrix, renderHourlyHeatmap, groupPill, anomalyChips, renderKpiCard, screen, drawScreen, drawPostCurve, zoomTrend, zoomFans, resetTrendZoom };
})();
