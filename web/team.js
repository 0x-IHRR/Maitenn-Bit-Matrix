// 团队模式专属前端模块：总览 / 周六→周五周报 / 周月排行 / 团队名单（模板导入导出、筛选分页、编辑、批量操作）。
(function () {
  function makeSlot() {
    return { loadedKey: '', pendingKey: '', data: null, error: '' };
  }

  const state = {
    slots: {
      overview: makeSlot(),
      weekly: makeSlot(),
      rankings: makeSlot(),
      accounts: makeSlot(),
    },

    overviewRange: 'this_week',
    overviewTab: 'owner',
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
  };

  function invalidate() {
    for (const slot of Object.values(state.slots)) {
      slot.loadedKey = '';
      slot.pendingKey = '';
      slot.error = '';
    }
  }

  function hasPendingProbe() {
    const rows = state.slots.accounts.data?.rows || [];
    return rows.some(r => r.status === 'checking');
  }

  // 统一数据加载器：失败回滚键并展示可重试错误，彻底避免永久卡在“正在加载…”或命中失败缓存
  function loadSlot(name, key, url, rerender) {
    const slot = state.slots[name];
    if (slot.loadedKey === key && slot.data) return slot;
    if (slot.pendingKey === key) return slot;
    slot.pendingKey = key;
    slot.error = '';
    api(url)
      .then(data => {
        if (slot.pendingKey !== key) return;
        slot.data = data;
        slot.loadedKey = key;
        slot.pendingKey = '';
        slot.error = '';
        rerender();
      })
      .catch(err => {
        if (slot.pendingKey !== key) return;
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
    if (v == null || !Number.isFinite(Number(v))) return `<span style="color:var(--t3)">${empty}</span>`;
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
    const map = {
      active: ['published', '✓', '正常运营'],
      warming: ['scheduled', '养', '养号中'],
      frozen: ['failed', '✕', '冻结'],
      abnormal: ['awaiting_user', '!', '异常预警'],
      inactive: ['idle', '⏸', row.healthLabel || '已暂搁'],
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

  function accountLinkCell(a, extraBadge = '') {
    const title = esc(a.displayName || `@${a.handle}`);
    const href = a.isPersonal ? `#/posts/${encodeURIComponent(a.handle)}` : `https://x.com/${encodeURIComponent(a.handle)}`;
    const linkAttrs = a.isPersonal
      ? `href="${href}" title="查看单号详情"`
      : `href="${href}" target="_blank" rel="noopener noreferrer" title="打开 X 主页"`;
    return `<a ${linkAttrs}><b>${title}</b></a><div class="fine">@${esc(a.handle)}${a.isPersonal ? ' · <span class="tm-tag self">个人矩阵</span>' : ''}${extraBadge}</div>`;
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
    const cards = `<div class="grid g4">
      <div class="panel tile accent-blue"><div class="lab">组内账号总数</div><div class="val">${fmt(s.totalAccounts)}</div><div class="dl">正常 ${fmt(s.activeCount)} · 养号 ${fmt(s.warmingCount)} · 冻结 ${fmt(s.frozenCount)}（${s.frozenRate ?? 0}%）${s.abnormalCount ? ` · 异常 ${fmt(s.abnormalCount)}` : ''}</div></div>
      <div class="panel tile accent-amber"><div class="lab">组内总曝光</div><div class="val">${s.impressions == null ? '未获取' : fmt(s.impressions)}</div><div class="dl">单号均曝光 ${s.avgImpressions == null ? '–' : fmt(s.avgImpressions)} · 成员 ${fmt(s.ownerCount)} 人</div></div>
      <div class="panel tile accent-green"><div class="lab">组内净涨粉</div><div class="val">${s.followerGrowth == null ? '未获取' : sgn(s.followerGrowth)}</div><div class="dl">单号均涨粉 ${s.avgFollowerGrowth == null ? '–' : sgn(s.avgFollowerGrowth)} · 累计粉丝 ${s.totalFollowers == null ? '–' : fmt(s.totalFollowers)}</div></div>
      <div class="panel tile accent-indigo"><div class="lab">组内发布条数</div><div class="val">${fmt(s.postsCount)}</div><div class="dl">单号均发布 ${s.avgPosts ?? 0} 帖 · 账号类型 ${fmt(s.accountTypeCount)} 类</div></div>
    </div>`;

    const viewTabs = [
      ['owner', `按成员汇总（${(d.byOwner || []).length}）`],
      ['type', `按账号类型（${(d.byAccountType || []).length}）`],
      ['account', `单账号明细（${(d.accounts || []).length}）`],
    ].map(([k, lab]) => `<button type="button" class="ct ${state.overviewTab === k ? 'on' : ''}" data-tm-ov-tab="${k}">${lab}</button>`).join('');

    let tableHtml = '';
    if (state.overviewTab === 'owner') {
      const rows = (d.byOwner || []).map(r => `<tr>
        <td><b>${esc(r.owner)}</b></td>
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
        <td>${accountLinkCell(a)}</td>
        <td>${esc(a.owner)}</td>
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

    return `<div class="tm-bar">
        <div class="tm-bar-l"><div class="ctabs" style="margin:0">${rangeTabs}</div><span class="mpill">${esc(d.window?.fullLabel || '')}</span></div>
        <div class="tm-bar-r"><a class="btn" href="#/team/accounts">管理团队名单</a>${syncBtn}</div>
      </div>
      ${cards}
      <div class="sec"><h2>组内多维拆解</h2><span class="note">单库共享采集 · 个人矩阵号已自动归入「${esc(d.viewerOwner || d.config?.selfOwnerName || '我')}」名下</span></div>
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
      lines.push(`| ${r.owner} | ${r.totalAccounts}/${r.activeCount}/${r.frozenCount}/${r.newAccounts} | ${r.postsCount} | ${r.impressions == null ? '未获取' : Number(r.impressions).toLocaleString('zh-CN')} | ${pctStr} | ${r.followerGrowth == null ? '未获取' : (r.followerGrowth > 0 ? '+' : '') + Number(r.followerGrowth).toLocaleString('zh-CN')} |`);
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

    const invCards = `<div class="grid g4">
      <div class="panel tile accent-blue"><div class="lab">账号盘点（总 / 正常 / 新增）</div><div class="val">${fmt(inv.total)}</div><div class="dl">正常 ${fmt(inv.active)}（${inv.activeRate ?? 0}%）· 养号 ${fmt(inv.warming)} · 新增 +${fmt(inv.newAccounts)}</div></div>
      <div class="panel tile accent-red"><div class="lab">冻结账号 / 占比</div><div class="val">${fmt(inv.frozen)} <span style="font-size:18px;font-weight:600;color:var(--crit)">${inv.frozenRate ?? 0}%</span></div><div class="dl">异常预警（非冻结）${fmt(inv.abnormal)} 个 · 上周新增 ${fmt(inv.prevNewAccounts)}</div></div>
      <div class="panel tile accent-amber"><div class="lab">周曝光 / 较上周环比</div><div class="val">${tot.impressions == null ? '未获取' : fmt(tot.impressions)}</div><div class="dl">${momChip(tot.mom?.impressions, { showDelta: true }) || '上期无对照'} · 周发布 ${fmt(tot.postsCount)} ${momChip(tot.mom?.postsCount)}</div></div>
      <div class="panel tile accent-green"><div class="lab">周涨粉 / 较上周环比</div><div class="val">${tot.followerGrowth == null ? '未获取' : sgn(tot.followerGrowth)}</div><div class="dl">${momChip(tot.mom?.followerGrowth, { showDelta: true }) || '上期无对照'} · 单号均曝光 ${tot.avgImpressions == null ? '–' : fmt(tot.avgImpressions)}</div></div>
    </div>`;

    const viewTabs = [
      ['owner', `按成员周报（${(d.byOwner || []).length}）`],
      ['type', `按账号类型周报（${(d.byAccountType || []).length}）`],
      ['account', `单账号周明细（${(d.accounts || []).length}）`],
    ].map(([k2, lab]) => `<button type="button" class="ct ${state.weeklyTab === k2 ? 'on' : ''}" data-tm-wk-tab="${k2}">${lab}</button>`).join('');

    let tbl = '';
    if (state.weeklyTab === 'owner') {
      const rows = (d.byOwner || []).map(r => `<tr>
        <td><b>${esc(r.owner)}</b></td>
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
        <td>${accountLinkCell(a, a.isNewInWindow ? ' · <span class="tm-tag self">本周新增</span>' : '')}</td>
        <td>${esc(a.owner)}</td>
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
      <div class="sec"><h2>每周三维明细与上周环比</h2><span class="note">周期严格按上海时间上周六 00:00 至本周五 23:59</span></div>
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

    const top3 = (d.ownerRanking || []).slice(0, 3);
    const podium = top3.length ? `<div class="tm-podium">${top3.map((r, idx) => `
      <div class="tm-pod r${idx + 1}">
        <div class="tm-pod-top">
          <span class="tm-rank-badge">TOP ${r.rank}</span>
          ${rankDeltaBadge(r.rankDelta, r.prevRank)}
        </div>
        <div class="tm-pod-name">${esc(r.owner)}</div>
        <div class="tm-pod-val">${esc(formatMetricValue(d.metric, r.metricValue))} ${momChip(r.metricMom)}</div>
        <div class="tm-pod-sub">
          <span>账号 ${fmt(r.totalAccounts)}（冻 ${fmt(r.frozenCount)}）</span>
          <span>发布 ${fmt(r.postsCount)}</span>
          <span>涨粉 ${r.followerGrowth == null ? '未获取' : sgn(r.followerGrowth)}</span>
        </div>
      </div>`).join('')}</div>` : '';

    const boardTabs = [
      ['owner', `人员排名（${(d.ownerRanking || []).length}）`],
      ['account', `单账号排名（${(d.accountRanking || []).length}）`],
      ['type', `账号类型排名（${(d.typeRanking || []).length}）`],
    ].map(([k2, lab]) => `<button type="button" class="ct ${state.rankTab === k2 ? 'on' : ''}" data-tm-rk-tab="${k2}">${lab}</button>`).join('');

    let boardHtml = '';
    if (state.rankTab === 'owner') {
      const rows = (d.ownerRanking || []).map(r => `<tr>
        <td><b>#${r.rank}</b> ${rankDeltaBadge(r.rankDelta, r.prevRank)}</td>
        <td><b>${esc(r.owner)}</b></td>
        <td class="n">${fmt(r.totalAccounts)}（正常 ${fmt(r.activeCount)} / 冻 ${fmt(r.frozenCount)}）</td>
        <td class="n"><b>${numText(r.impressions, '未获取')}</b></td>
        <td class="n">${numText(r.avgImpressions)}</td>
        <td class="n">${growthHtml(r.followerGrowth)}</td>
        <td class="n">${fmt(r.postsCount)}</td>
        <td class="n">${momChip(r.metricMom) || '<span style="color:var(--t3)">–</span>'}</td>
      </tr>`).join('') || '<tr><td colspan="8"><div class="empty" style="height:14vh">暂无人员排名数据</div></td></tr>';
      boardHtml = `<div class="tw"><table><thead><tr><th>排名</th><th>成员</th><th class="n">在管账号</th><th class="n">总曝光</th><th class="n">单号均曝光</th><th class="n">净涨粉</th><th class="n">发布条数</th><th class="n">主指标环比</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (state.rankTab === 'account') {
      const typeOpts = (d.availableTypes || []).map(t => `<option value="${esc(t)}" ${state.rankAccountType === t ? 'selected' : ''}>${esc(t)}</option>`).join('');
      const typeFilter = `<div style="margin-bottom:10px;display:flex;align-items:center;gap:8px">
        <select class="tm-sel" id="tm-rk-type-filter"><option value="all">全部账号类型</option>${typeOpts}</select>
        <span class="fine" style="margin:0">展示前 100 名 · 当前按 ${esc(metricLabel(d.metric === 'avgImpressions' ? 'impressions' : d.metric))} 降序</span>
      </div>`;
      const rows = (d.accountRanking || []).slice(0, 100).map(a => `<tr>
        <td><b>#${a.rank}</b> ${rankDeltaBadge(a.rankDelta, a.prevRank)}</td>
        <td>${accountLinkCell(a)}</td>
        <td>${esc(a.owner)}</td>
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
          ${s.errorCount ? `<span class="st-chip failed"><i>✕</i>错误跳过 ${fmt(s.errorCount)}</span>` : ''}
        </div>
        ${errItems.length ? `<div class="tw" style="max-height:180px;overflow:auto;margin-bottom:10px"><table><thead><tr><th>文件行号</th><th>原内容</th><th>原因</th></tr></thead><tbody>${errItems.map(e => `<tr><td>第 ${e.lineNo} 行</td><td>${esc(e.rawHandle || e.handle || '–')}</td><td style="color:var(--crit)">${esc((e.errors || []).join('；'))}</td></tr>`).join('')}</tbody></table></div>` : ''}
        <div style="display:flex;gap:8px;align-items:center">
          <button type="button" class="btn pri" id="tm-imp-commit" ${okCount === 0 ? 'disabled' : ''}>第二步：确认导入 ${okCount} 个账号</button>
          <span class="fine" style="margin:0">个人矩阵号关联时自动保留原有昵称与备注，绝不污染个人版</span>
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
    const allPageChecked = pageRows.length > 0 && pageRows.every(r => state.acctSelected.has(r.handle));
    const tbody = pageRows.map(r => {
      const checked = state.acctSelected.has(r.handle);
      const tagsHtml = (r.tags || []).map(t => `<span class="tm-tag">${esc(t)}</span>`).join('');
      const mainRow = `<tr>
        <td style="width:32px"><input type="checkbox" data-tm-sel="${esc(r.handle)}" ${checked ? 'checked' : ''}></td>
        <td>${accountLinkCell(r)}</td>
        <td><b>${esc(r.owner)}</b></td>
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
            <option value="paused">设为暂搁</option>
          </select></label>
          <label>备注<input class="tm-inp" id="tm-ed-note" value="${esc(r.note)}" style="min-width:0"></label>
          <div><button type="button" class="btn pri" id="tm-ed-save" data-handle="${esc(r.handle)}" style="width:100%">保存修改</button></div>
        </div>
      </td></tr>`;
    }).join('') || '<tr><td colspan="9"><div class="empty" style="height:16vh">当前筛选条件下没有账号</div></td></tr>';

    const pager = `<div class="tm-pager">
      <span>共 ${fmt(d.total)} 个账号 · 第 ${d.page} / ${d.totalPages} 页</span>
      <div style="display:flex;gap:6px">
        <button type="button" class="btn" data-tm-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button type="button" class="btn" data-tm-page="${d.page + 1}" ${d.page >= d.totalPages ? 'disabled' : ''}>下一页</button>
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
        <div class="tw"><table><thead><tr>
          <th style="width:32px"><input type="checkbox" id="tm-sel-all" ${allPageChecked ? 'checked' : ''}></th>
          <th>账号</th><th>归属成员</th><th>账号类型</th><th>状态</th><th>入组日期</th><th>标签</th><th>备注</th><th style="text-align:right">操作</th>
        </tr></thead><tbody>${tbody}</tbody></table></div>
        ${pager}
      </div>`;
  }

  function renderSystemSection(S, foldAttr) {
    const cfg = S.teamConfig || { selfOwnerName: '我', teamDayCap: 600, frozenCheckDays: 7 };
    const pool = S.observers || { mode: 'local_chrome', total: 0, enabledCount: 0, readyCount: 0, items: [] };
    const expiredCount = (pool.items || []).filter(i => i.state === 'auth_expired').length;
    const modeChip = expiredCount > 0
      ? `<span class="st-chip failed"><i>!</i>${expiredCount} 个观察号会话过期，请更新 Cookie</span>`
      : (pool.mode === 'pool'
        ? `<span class="st-chip published"><i>✓</i>观察号池（可用 ${pool.readyCount} / 总 ${pool.total}）</span>`
        : `<span class="st-chip idle"><i>本</i>本机 Chrome 单会话</span>`);

    const obsList = (pool.items || []).map(obs => {
      const chipMap = {
        ready: ['published', '✓', '可用'],
        cooldown: ['awaiting_user', '⏳', `冷却剩 ${Math.ceil((obs.cooldownSecondsLeft || 0) / 60)}m`],
        auth_expired: ['failed', '✕', '会话过期'],
        disabled: ['idle', '⏸', '已停用'],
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

    // 有观察号会话过期时自动展开折叠卡片，确保显性告警不漏看
    const openAttr = expiredCount > 0 ? `${foldAttr('team-cfg')} open` : foldAttr('team-cfg');
    const teamMcp = S.teamMcp || { serverName: 'x-team-monitor', command: 'node', entryPath: 'mcp-team.mjs', dataDir: '', tools: [] };
    const teamMcpEntry = {
      command: teamMcp.command,
      args: [teamMcp.entryPath],
    };
    if (teamMcp.dataDir) teamMcpEntry.env = { XM_DATA_DIR: teamMcp.dataDir };
    const teamMcpJson = JSON.stringify({ mcpServers: { [teamMcp.serverName]: teamMcpEntry } }, null, 2);
    const teamMcpToolsHtml = (teamMcp.tools || []).map(t => `<div class="mcp-tool"><b>${esc(t.name)}</b><span>${esc(t.description)}</span></div>`).join('');
    const teamMcpPrompt = `请帮我把本地「X 团队数据监控」独立只读 MCP Server（与个人版完全隔离）配置到当前 AI 客户端：\n1. 服务名：${teamMcp.serverName}\n2. 启动命令：${teamMcp.command} ${teamMcp.entryPath}\n3. 环境变量：XM_DATA_DIR=${teamMcp.dataDir}\n配置完成后请调用 get_team_overview 核验连通。`;

    return `<details class="panel cfg-fold" ${openAttr}>
      <summary><div class="cfg-fold-hd"><h3>团队配置与观察号轮询池</h3>${expiredCount > 0 ? `<span class="st-chip failed"><i>!</i>${expiredCount} 个观察号过期</span>` : `<span class="fine" style="margin:0">我的名字：${esc(cfg.selfOwnerName)} · 日限额 ${fmt(cfg.teamDayCap)} · ${pool.mode === 'pool' ? `观察号池 ${pool.readyCount}/${pool.total} 可用` : '本机 Chrome'}</span>`}</div></summary>
      <div class="cfg-fold-body">
        <div class="tm-box" style="margin-bottom:14px">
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
        </div>
        <div class="tm-box" style="margin-bottom:0">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h4 style="margin:0">只读观察号轮询池（observers.json · 600 权限本地保存，永不回显明文）</h4>
            ${modeChip}
          </div>
          ${obsList}
          <div class="tm-edit-grid" style="margin-top:10px">
            <label>观察号备注名 *<input class="tm-inp" id="obs-label" placeholder="如：观察号 1" style="min-width:0"></label>
            <label>auth_token *<input class="tm-inp" id="obs-token" type="password" autocomplete="off" placeholder="X Cookie auth_token" style="min-width:0"></label>
            <label>ct0 *<input class="tm-inp" id="obs-ct0" type="password" autocomplete="off" placeholder="X Cookie ct0" style="min-width:0"></label>
            <label>独立代理（选填）<input class="tm-inp" id="obs-proxy" placeholder="http://127.0.0.1:7890" style="min-width:0"></label>
            <div><button type="button" class="btn pri" id="obs-add" style="width:100%">+ 添加观察号</button></div>
          </div>
        </div>
      </div>
    </details>
    <details class="panel cfg-fold" ${foldAttr('team-mcp')}>
      <summary><div class="cfg-fold-hd"><h3>团队独立 MCP 外部 AI 接入（x-team-monitor）</h3><span class="st-chip published"><i>✓</i>${(teamMcp.tools || []).length || 5} 个团队只读工具 · 与个人 MCP 物理隔离</span></div></summary>
      <div class="cfg-fold-body">
        <div class="fine" style="margin:0 0 8px">专用于全组宏观复盘、周六→周五周报、人员/单号排名与冻结异常归因；与下方个人版 <code>x-matrix-monitor</code> 物理拆分为两个独立 MCP Server，杜绝 AI 混淆队友账号与你的个人矩阵。</div>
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
    </details>`;
  }

  async function handleClick(event, { render, load }) {
    const t = event.target;
    const retryBtn = t.closest('[data-tm-retry]');
    if (retryBtn) {
      const slot = state.slots[retryBtn.dataset.tmRetry];
      if (slot) { slot.loadedKey = ''; slot.pendingKey = ''; slot.error = ''; }
      render();
      return true;
    }
    const ovRange = t.closest('[data-tm-ov-range]');
    if (ovRange) { state.overviewRange = ovRange.dataset.tmOvRange; render(); return true; }
    const ovTab = t.closest('[data-tm-ov-tab]');
    if (ovTab) { state.overviewTab = ovTab.dataset.tmOvTab; render(); return true; }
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
      if (!confirm(`确认将已勾选的 ${handles.length} 个账号移出团队名单？（个人矩阵号只会解除团队关联，绝不影响个人版）`)) return true;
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
        invalidate();
        await load();
      } catch (err) { toast(err.message); }
      finally { if (t.isConnected) t.disabled = false; }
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
      const rows = state.slots.accounts.data?.rows || [];
      if (t.checked) rows.forEach(r => state.acctSelected.add(r.handle));
      else rows.forEach(r => state.acctSelected.delete(r.handle));
      render();
      return true;
    }
    if (t.dataset?.tmSel) {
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

  window.TeamUI = {
    invalidate,
    hasPendingProbe,
    renderOverview,
    renderWeekly,
    renderRankings,
    renderAccounts,
    renderSystemSection,
    handleClick,
    handleChange,
    handleInput,
  };
})();
