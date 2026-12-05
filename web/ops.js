// 个人板块「运营」工作台与单号运营处方卡（严格只读采集 + 本地打卡/实验记录，绝不触发任何外部写操作）。
(() => {
  const state = {
    wb: null,
    loading: false,
    error: '',
    seed: '',
    labOpen: false,
    sopFormOpen: false,
    editingSopId: '',
    expFormOpen: false,
    expFilter: 'all',
    acctEditHandle: '',
    aiBusy: false,
    briefingExpanded: false,
    overdueOpen: false,
    drawerGroupKey: '',
    decBusy: false,
    pendingForceReload: false,
  };

  function invalidate() {
    state.wb = null;
    state.error = '';
  }

  async function ensureLoaded(renderFn, force = false) {
    if (state.loading) {
      if (force) state.pendingForceReload = true;
      return;
    }
    if (state.wb && !force) return;
    state.loading = true;
    state.error = '';
    try {
      const qs = state.seed ? `?seed=${encodeURIComponent(state.seed)}` : '';
      state.wb = await api(`/api/ops/workbench${qs}`);
    } catch (err) {
      state.error = err?.message || '加载运营工作台失败';
    } finally {
      state.loading = false;
      if (typeof renderFn === 'function') renderFn();
      if (state.pendingForceReload) {
        state.pendingForceReload = false;
        ensureLoaded(renderFn, true);
      }
    }
  }

  function zoneTone(zone) {
    return zone === 'red' ? 'bad' : (zone === 'yellow' ? 'warn' : 'ok');
  }

  function zoneDot(zone) {
    return stDot(zoneTone(zone));
  }

  function shortReason(reason = '') {
    const s = String(reason || '').trim();
    if (!s) return '';
    if (s.includes('搜索不可见')) return '搜索不可见';
    if (s.includes('限流')) return '疑似限流';
    if (s.includes('封禁')) return '账号异常';
    return s.length > 10 ? `${s.slice(0, 10)}…` : s;
  }

  function formatDuration(minutes) {
    if (minutes == null || !Number.isFinite(minutes)) return '';
    const m = Math.max(0, Math.round(minutes));
    if (m === 0) return '即将到点';
    if (m < 60) return `还剩 ${m}m`;
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return rem ? `还剩 ${h}h${rem}m` : `还剩 ${h}h`;
  }

  function briefingStaleDays(briefing) {
    if (!briefing) return 0;
    const raw = briefing.updatedAt || (briefing.date ? `${briefing.date}T09:00:00+08:00` : '');
    if (!raw) return 0;
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return 0;
    const diffHours = (Date.now() - ms) / 3600e3;
    return diffHours >= 24 ? Math.max(1, Math.floor(diffHours / 24)) : 0;
  }

  // 文字四层颜色规则：动作在前（--text-1 + 600），依据在后（--text-2）
  function formatActionLine(rawText = '') {
    const s = String(rawText || '').trim();
    if (!s) return '';
    const dotIdx = s.indexOf(' · ');
    if (dotIdx > 0) {
      return `<span class="ops-act">${esc(s.slice(0, dotIdx))}</span><span class="ops-why"> · ${esc(s.slice(dotIdx + 3))}</span>`;
    }
    const colonIdx = s.indexOf('：');
    if (colonIdx > 0 && colonIdx <= 18) {
      return `<span class="ops-act">${esc(s.slice(0, colonIdx))}</span><span class="ops-why">：${esc(s.slice(colonIdx + 1))}</span>`;
    }
    return `<span class="ops-act">${esc(s)}</span>`;
  }

  // AI 参谋建议条：正文统一 15px --text-1，括号内补充依据弱化为 --text-2，若有冒号前动作则加粗
  function formatBriefingLine(rawText = '') {
    const s = String(rawText || '').trim();
    if (!s) return '';
    const colonIdx = s.indexOf('：');
    if (colonIdx > 0 && colonIdx <= 20) {
      const head = s.slice(0, colonIdx);
      const rest = s.slice(colonIdx + 1);
      return `<strong class="ops-ai-lead">${esc(head)}：</strong>${formatParenSub(rest)}`;
    }
    return formatParenSub(s);
  }

  function formatParenSub(text = '') {
    const m = text.match(/^(.*?)([（(][^）)]{4,}[）)])$/);
    if (m && m[1].trim().length >= 6) {
      return `${esc(m[1])}<span class="ops-why">${esc(m[2])}</span>`;
    }
    return esc(text);
  }

  // 把 doMore / doLess / watch 轮转交错为单列编号清单，默认前 3 条天然覆盖「加 / 减 / 盯」
  function buildBriefingItems(briefing) {
    if (!briefing) return [];
    const buckets = [
      (briefing.doMore || []).map(text => ({ kind: 'more', badge: '加', text })),
      (briefing.doLess || []).map(text => ({ kind: 'less', badge: '减', text })),
      (briefing.watch || []).map(text => ({ kind: 'watch', badge: '盯', text })),
    ];
    const items = [];
    const maxLen = Math.max(...buckets.map(b => b.length), 0);
    for (let i = 0; i < maxLen; i += 1) {
      for (const b of buckets) {
        if (b[i]) items.push(b[i]);
      }
    }
    return items;
  }

  function progressRingSvg(done, total, size = 22) {
    const pctVal = total > 0 ? Math.max(0, Math.min(100, (done / total) * 100)) : 100;
    const r = 8.5;
    const c = 2 * Math.PI * r;
    const dash = (pctVal / 100) * c;
    const tone = pctVal >= 100 ? 'success' : 'accent';
    return `<span class="h-ring ${tone}" style="--rs:${size}px" aria-hidden="true"><svg width="${size}" height="${size}" viewBox="0 0 22 22"><circle class="h-ring-bg" cx="11" cy="11" r="${r}" fill="none" stroke-width="2.4"/><circle class="h-ring-fg" cx="11" cy="11" r="${r}" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 11 11)"/></svg></span>`;
  }

  function resolveRescueGroups(wb) {
    if (Array.isArray(wb.rescueGroups)) return wb.rescueGroups;
    const rescues = wb.rescueQueue || [];
    const groupMap = new Map();
    for (const item of rescues) {
      const key = `${item.asset.rescueDecision}|${item.asset.tier || item.asset.label}`;
      const list = groupMap.get(key) || [];
      list.push(item);
      groupMap.set(key, list);
    }
    return [...groupMap.entries()].map(([key, items]) => {
      const first = items[0];
      const isAbandon = first.asset.rescueDecision === 'consider_abandon';
      return {
        key,
        decision: first.asset.rescueDecision,
        assetTier: first.asset.tier,
        assetLabel: first.asset.label,
        actionText: isAbandon ? '建议止损换号' : '建议补保证金救仓',
        reasonText: first.asset.rescueSummary,
        allDecided: items.every(i => Boolean(i.decisionStatus || i.done)),
        unifiedDecision: items.every(i => i.decisionStatus === 'abandon') ? 'abandon' : (items.every(i => i.decisionStatus === 'rescue') ? 'rescue' : ''),
        pendingCount: items.filter(i => !i.decisionStatus && !i.done).length,
        stageReason: first.stageReason,
        rescueSteps: first.asset.rescueSteps || [],
        items,
      };
    });
  }

  // 供矩阵总表使用的极简迷你健康环 + 阶段（悬停浮层展开全部明细，告别高饱和糖果胶囊）
  function renderMatrixPill(diag) {
    if (!diag) return '<span class="muted-dash">—</span>';
    const zone = diag.pill?.zone || diag.health?.zone || 'green';
    const score = diag.health?.score ?? 100;
    const level = zone === 'red' ? 'bad' : (zone === 'yellow' ? 'warn' : 'idle');
    const lines = [
      `阶段：${diag.stageLabel}${diag.stage === 'warming' ? `（第 ${diag.warmingDay} 天）` : ''} · 权重：${diag.weight?.label || '—'}（${diag.weight?.score ?? 0}分）`,
      `仓位健康度：${score}/100（${diag.health?.label || '参考值'}） · 资产：${diag.asset?.label || '—'}`,
      `今日建议配额：${diag.dailyQuota} 帖 · 策略：${diag.sopName || '默认'}`,
      `内容诊断：${diag.contentDiagnosis?.label || '正常'}`,
    ];
    const clues = (diag.health?.deductions || []).map(d => `-${d.points}分 ${d.label}：${d.action}`);
    const labelText = zone === 'green'
      ? (diag.pill?.text || diag.stageLabel)
      : (zone === 'red' ? '红牌' : '黄牌');
    return `<span class="ops-health-cell anom-chip" tabindex="0" data-tip-title="${esc(diag.displayName)} · 运营体检" data-tip-badge="参考值" data-tip-level="${level}" data-tip-lines="${esc(JSON.stringify(lines))}"${clues.length ? ` data-tip-clues="${esc(JSON.stringify(clues))}"` : ''}>${healthRing(score, zone, 20)}<b class="num">${score}</b><span class="oh-lab">${esc(labelText)}</span></span>`;
  }

  // 单号详情页顶部「单号运营处方卡」
  function renderAccountCard(S, handle) {
    const diag = S?.opsMap?.[handle];
    if (!diag) return '';
    const templates = S?.sopTemplates || [];
    const watch = (S?.watchlist || []).find(w => w.handle === handle) || {};
    const editing = state.acctEditHandle === handle;
    const zone = diag.health.zone;
    const barPct = Math.max(4, Math.min(100, diag.health.score));

    const deductionsHtml = diag.health.deductions.length
      ? `<ul class="ops-deduct-list">${diag.health.deductions.map(d => `<li><b>-${d.points}分 ${esc(d.label)}</b><span>${esc(d.action)}</span></li>`).join('')}</ul>`
      : `<div class="ops-ok-note">${ico('shield-check', { size: 15 })}<span>近期发帖节律、外链控制与 #Tag 均符合安全基线</span></div>`;

    const isAbandon = diag.asset.rescueDecision === 'consider_abandon';
    const rescueHtml = diag.asset.rescueSteps?.length
      ? `<div class="ops-rescue-inline ${isAbandon ? 'is-abandon' : ''}">
          <div class="ops-rescue-title">${ico(isAbandon ? 'scale' : 'wrench', { size: 15 })}<span>${isAbandon ? '资产 ROI 提醒：可考虑止损换号' : '补保证金救仓剧本'}</span></div>
          <div class="ops-rescue-sub">${esc(diag.asset.rescueSummary)}</div>
          <ol>${diag.asset.rescueSteps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
        </div>`
      : '';

    const editForm = editing
      ? `<div class="ops-calib-form">
          <div class="ops-calib-grid">
            <div><label class="lab">绑定 SOP 策略</label><select class="inp" id="ops-acct-sop">
              <option value="">自动匹配默认策略</option>
              ${templates.map(t => `<option value="${esc(t.id)}" ${watch.sop_id === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
            </select></div>
            <div><label class="lab">阶段人工校准</label><select class="inp" id="ops-acct-stage">
              <option value="" ${!watch.stage_override ? 'selected' : ''}>自动按数据推演</option>
              <option value="warming" ${watch.stage_override === 'warming' ? 'selected' : ''}>冷启养号期</option>
              <option value="growing" ${watch.stage_override === 'growing' ? 'selected' : ''}>爬坡起量期</option>
              <option value="scaling" ${watch.stage_override === 'scaling' ? 'selected' : ''}>稳定放量期</option>
              <option value="recovering" ${watch.stage_override === 'recovering' ? 'selected' : ''}>异常恢复期</option>
            </select></div>
            <div><label class="lab">矩阵角色</label><select class="inp" id="ops-acct-role">
              <option value="" ${!watch.account_role ? 'selected' : ''}>未指定</option>
              <option value="official" ${watch.account_role === 'official' ? 'selected' : ''}>官方主力（稳健）</option>
              <option value="reserve" ${watch.account_role === 'reserve' ? 'selected' : ''}>健康储备</option>
              <option value="test" ${watch.account_role === 'test' ? 'selected' : ''}>激进测试</option>
            </select></div>
            <div><label class="lab">养号起算日</label><input class="inp" type="date" id="ops-acct-start" value="${esc(watch.warming_start || watch.added_at || '')}"></div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-top:12px">
            <label class="swrow" style="margin:0"><input class="switch" type="checkbox" id="ops-acct-bluev" ${watch.is_blue_v ? 'checked' : ''}><span>已开通蓝 V（风控缓冲参考）</span></label>
            <div style="display:flex;gap:8px">
              <button class="btn" type="button" data-ops-acct-cancel>取消</button>
              <button class="btn pri" type="button" data-ops-acct-save="${esc(handle)}">保存校准（切换 SOP 将自动拍基线）</button>
            </div>
          </div>
        </div>`
      : '';

    const bd = diag.weight.breakdown || {};
    const weightTip = `权重拆解：中位浏览 ${bd.viewsScore ?? 0}/40 · 粉丝 ${bd.followerScore ?? 0}/25 · 深互动 ${bd.deepScore ?? 0}/25 · 搜索/蓝V ${bd.visScore ?? 0}/10`;
    return `<div class="panel ops-acct-card">
      <div class="ops-acct-hd">
        <div class="ops-acct-tags">
          <span class="st-l1 ${zoneTone(zone)}">${zoneDot(zone)}${esc(diag.stageLabel)}${diag.stage === 'warming' ? ` · D${diag.warmingDay}` : ''}</span>
          <span class="b-tag" data-tip="${esc(weightTip)}">${esc(diag.weight.label)} · ${diag.weight.score}分</span>
          <span class="b-tag">${esc(diag.asset.label)}</span>
          <span class="b-tag">${esc(diag.sopName)}</span>
          ${diag.roleLabel ? `<span class="b-tag">${esc(diag.roleLabel)}</span>` : ''}
          ${diag.isBlueV ? '<span class="b-tag accent">蓝V</span>' : ''}
        </div>
        <button class="btn sm" type="button" data-ops-acct-toggle="${esc(handle)}">${ico('sliders-horizontal', { size: 13 })}<span>${editing ? '收起校准' : '校准阶段 / SOP'}</span></button>
      </div>
      ${editForm}
      <div class="ops-acct-grid">
        <div class="ops-acct-col">
          <div class="ops-meter-hd">
            <span>仓位安全健康度 <span class="ico-tip" data-tip="${esc(weightTip)}">${ico('info', { size: 13 })}</span></span>
            <b class="ops-score ${zone} num">${diag.health.score} / 100 · ${esc(diag.health.label)}</b>
          </div>
          <div class="ops-meter"><i class="${zone}" style="width:${barPct}%"></i></div>
          <div class="stat-pairs" style="margin-top:12px">
            <div class="sp-item"><span class="sp-k">今日建议配额</span><b class="sp-v num">${diag.dailyQuota} 帖</b></div>
            <div class="sp-item"><span class="sp-k">外链状态</span><b class="sp-v">${diag.linkPolicy.allowed ? '已解锁' : '暂禁'}</b></div>
          </div>
          <div class="fine" style="margin:8px 0 0">${esc(diag.linkPolicy.label)}</div>
        </div>
        <div class="ops-acct-col">
          <div class="ops-sub-hd">内容 × 钩子诊断：<b>${esc(diag.contentDiagnosis.label)}</b></div>
          <div class="fine" style="margin:4px 0 10px;color:var(--t2)">${esc(diag.contentDiagnosis.advice)}</div>
          ${deductionsHtml}
        </div>
      </div>
      ${rescueHtml}
    </div>`;
  }

  function renderStickyBar(wb) {
    const c = wb.counts || {};
    const totalDone = c.totalDone ?? ((c.postDone || 0) + (c.warmingDone || 0) + (c.rescueDone || 0));
    const totalTasks = c.totalTasks ?? ((c.postTotal || 0) + (c.warmingTotal || 0) + (c.redCount || 0));
    const next = wb.nextTask || null;
    const durText = next ? formatDuration(next.minutesUntil) : '';

    let nextHtml = '';
    if (next) {
      nextHtml = `<button type="button" class="ops-sticky-next" data-scroll-to="ops-next-task">
        <span class="osn-k">下一条</span>
        <b class="mono-num osn-time">${esc(next.recommendedTime)}</b>
        <span class="osn-name">${esc(next.displayName)}</span>
        ${durText ? `<span class="osn-dur">（${esc(durText)}）</span>` : ''}
      </button>`;
    } else if ((c.warmingTotal || 0) > (c.warmingDone || 0)) {
      const remWarm = (c.warmingTotal || 0) - (c.warmingDone || 0);
      nextHtml = `<button type="button" class="ops-sticky-next" data-scroll-to="ops-timeline">
        <span class="osn-k">今日定时已清</span>
        <span class="osn-name">还有 ${remWarm} 个养号打卡</span>
      </button>`;
    } else if (totalTasks > 0 && totalDone >= totalTasks) {
      nextHtml = `<span class="ops-sticky-done">${ico('shield-check', { size: 15 })}<span>今日作战单已全部完成</span></span>`;
    } else {
      nextHtml = `<span class="ops-meta-txt">今日暂无待执行的定时任务</span>`;
    }

    const pendingDec = c.pendingDecisionCount ?? 0;
    const overdueCnt = c.overdueCount ?? 0;

    return `<div class="panel ops-sticky-bar">
      <div class="ops-sticky-left">
        <button type="button" class="ops-sticky-prog" data-scroll-to="ops-timeline" data-tip="包含今日发帖、养号打卡与异常决策总进度">
          ${progressRingSvg(totalDone, totalTasks, 22)}
          <span class="osp-label">今日进度</span>
          <b class="num osp-num">${totalDone}<span class="sp-slash">/${totalTasks}</span></b>
        </button>
        <span class="ops-sticky-sep" aria-hidden="true"></span>
        ${nextHtml}
      </div>
      <div class="ops-sticky-right">
        ${pendingDec > 0 ? `<button type="button" class="ops-sticky-chip warn" data-scroll-to="ops-decisions"><i class="st-dot bad"></i><span>待决定 ${pendingDec}</span></button>` : ''}
        ${overdueCnt > 0 ? `<button type="button" class="ops-sticky-chip" data-scroll-to="ops-timeline"><span>已过点 ${overdueCnt}</span></button>` : ''}
        ${wb.disclaimer ? `<button type="button" class="ico-btn" data-tip="${esc(wb.disclaimer)}" aria-label="规则说明">${ico('info', { size: 15 })}</button>` : ''}
      </div>
    </div>`;
  }

  function renderBriefingBlock(S, briefing) {
    const aiReady = Boolean(S?.ai?.enabled);
    const staleDays = briefingStaleDays(briefing);
    const refreshBtn = aiReady
      ? `<button class="btn sm${staleDays > 0 ? ' pri' : ''}" type="button" id="ops-ai-refresh" ${state.aiBusy ? 'disabled' : ''}>${ico('refresh-cw', { size: 13 })}<span>${state.aiBusy ? '生成中…' : '刷新建议'}</span></button>`
      : `<a class="btn sm" href="#/system">${ico('settings-2', { size: 13 })}<span>配置 AI / MCP</span></a>`;

    if (!briefing) {
      return `<section class="panel briefing-card ops-section" id="ops-briefing">
        <div class="briefing-head">
          <div class="briefing-title">${icoBox('sparkles', 'accent', 15)}<h3>今日 AI 建议</h3><span class="briefing-meta">已融合阶段、健康度与避坑记忆</span></div>
          <div class="briefing-tags">${refreshBtn}</div>
        </div>
        <div class="ops-why" style="font-size:14px;line-height:1.7">还没有 AI 运营简报。你可以在右侧点击生成（需在系统页配置兼容接口），或直接让 Claude / Codex 通过本地 MCP 写入。</div>
      </section>`;
    }

    const updatedTag = briefing.updatedAt ? when(briefing.updatedAt) : (briefing.date || '');
    const winTag = briefing.dataWindow || '近 7 天 + 近 30 天基线';
    const metaLine = [updatedTag, winTag].filter(Boolean).join(' · ');

    const allItems = buildBriefingItems(briefing);
    const defaultCount = 3;
    const hasMore = allItems.length > defaultCount;
    const shownItems = state.briefingExpanded ? allItems : allItems.slice(0, defaultCount);

    const listHtml = shownItems.length
      ? `<ol class="briefing-checklist">${shownItems.map((item, idx) => `
          <li class="bc-item">
            <span class="bc-num mono-num" aria-hidden="true">${idx + 1}</span>
            <div class="bc-text">${formatBriefingLine(item.text)}</div>
            <span class="bc-tag ${item.kind}">${esc(item.badge)}</span>
          </li>`).join('')}</ol>`
      : '';

    const toggleHtml = hasMore
      ? `<div class="briefing-ft">
          <button type="button" class="ops-text-toggle" id="ops-briefing-toggle">
            <span>${state.briefingExpanded ? '收起至重点 3 条' : `展开全部 ${allItems.length} 条`}</span>
            ${ico('chevron-down', { size: 14, cls: state.briefingExpanded ? 'is-open' : '' })}
          </button>
        </div>`
      : '';

    return `<section class="panel briefing-card ops-section" id="ops-briefing">
      <div class="briefing-head">
        <div class="briefing-title">
          ${icoBox('sparkles', 'accent', 15)}
          <h3>今日 AI 建议</h3>
          ${metaLine ? `<span class="briefing-meta">${esc(metaLine)}</span>` : ''}
          ${staleDays > 0 ? `<span class="ops-stale-pill" data-tip="该建议已超过 24 小时未刷新，建议点击右侧更新">已过 ${staleDays} 天</span>` : ''}
        </div>
        <div class="briefing-tags">${refreshBtn}</div>
      </div>
      ${briefing.headline ? `<div class="briefing-headline-hero">${esc(briefing.headline)}</div>` : ''}
      ${listHtml}
      ${toggleHtml}
    </section>`;
  }

  function renderDecisionsBlock(wb) {
    const groups = resolveRescueGroups(wb);
    const hots = wb.hotAlerts || [];
    if (!groups.length && !hots.length) return '';

    const pendingTotal = groups.reduce((acc, g) => acc + (g.pendingCount || 0), 0);

    const groupRows = groups.map(group => {
      const isAbandon = group.decision === 'consider_abandon';
      const handlesJson = esc(JSON.stringify(group.items.map(i => i.handle)));
      const reasonTag = shortReason(group.stageReason);

      const dotCls = !group.allDecided
        ? 'bad'
        : (group.unifiedDecision === 'abandon' ? 'muted' : 'ok');

      const accountsHtml = group.items.map(item => `
        <a class="ops-dec-acct" href="#/posts/${encodeURIComponent(item.handle)}" data-tip="仓位健康度 ${item.health.score}/100 · ${esc(item.asset.label)}${item.followers != null ? ` · ${item.followers} 粉` : ''}">${esc(item.displayName)}</a>`).join('<span class="ops-dot-sep" aria-hidden="true">·</span>');

      const decidedBadge = (() => {
        if (!group.allDecided) return '';
        if (group.unifiedDecision === 'abandon') return '<span class="ops-dec-state muted">已选换号 · 今日发帖已移除</span>';
        if (group.unifiedDecision === 'rescue') return '<span class="ops-dec-state ok">已开始救仓</span>';
        return '<span class="ops-dec-state">已处理</span>';
      })();

      const actionsHtml = !group.allDecided
        ? (isAbandon
          ? `<button class="btn sm pri" type="button" data-ops-decide="abandon" data-handles="${handlesJson}" ${state.decBusy ? 'disabled' : ''}>换号</button>
             <button class="btn sm" type="button" data-ops-decide="rescue" data-handles="${handlesJson}" ${state.decBusy ? 'disabled' : ''}>继续救</button>
             <button class="ops-link-btn" type="button" data-ops-drawer="${esc(group.key)}">详情</button>`
          : `<button class="btn sm pri" type="button" data-ops-decide="rescue" data-handles="${handlesJson}" ${state.decBusy ? 'disabled' : ''}>开始救</button>
             <button class="ops-link-btn" type="button" data-ops-drawer="${esc(group.key)}">详情</button>`)
        : `${decidedBadge}
           <button class="ops-link-btn" type="button" data-ops-decide="clear" data-handles="${handlesJson}" ${state.decBusy ? 'disabled' : ''}>撤销</button>
           <button class="ops-link-btn" type="button" data-ops-drawer="${esc(group.key)}">详情</button>`;

      return `<div class="ops-dec-row ${group.allDecided ? 'is-decided' : ''}">
        <span class="ops-dec-dot ${dotCls}" aria-hidden="true"></span>
        <div class="ops-dec-main">
          <div class="ops-dec-accts">
            ${accountsHtml}
            ${group.items.length > 1 ? `<span class="ops-dec-cnt num">${group.items.length} 个号</span>` : ''}
            ${reasonTag ? `<span class="b-tag" data-tip="${esc(group.stageReason || '')}">${esc(reasonTag)}</span>` : ''}
          </div>
          <div class="ops-dec-line">
            <span class="ops-act">${esc(group.actionText)}</span><span class="ops-why"> · ${esc(group.reasonText)}</span>
          </div>
        </div>
        <div class="ops-dec-acts">${actionsHtml}</div>
      </div>`;
    }).join('');

    const hotRows = hots.map(h => `
      <div class="ops-dec-row ops-hot-row">
        <span class="ops-dec-dot warn" aria-hidden="true"></span>
        <div class="ops-dec-main">
          <div class="ops-dec-accts">
            <a class="ops-dec-acct" href="#/post/${encodeURIComponent(h.postId)}">${esc(h.displayName)}</a>
            <span class="b-tag num">24h 爆帖 · ${Number(h.impressions).toLocaleString('en-US')} 浏览</span>
          </div>
          <div class="ops-dec-line">
            <span class="ops-act">${esc(h.tip)}</span>
          </div>
          <div class="ops-meta-txt" style="margin-top:2px;font-size:var(--fs-micro)">${esc(h.text)}</div>
        </div>
        <div class="ops-dec-acts">
          <a class="btn sm" href="#/post/${encodeURIComponent(h.postId)}">查看帖子 ${ico('arrow-up-right', { size: 12 })}</a>
        </div>
      </div>`).join('');

    return `<section class="ops-section" id="ops-decisions">
      <div class="sec sec-ico">
        <div class="sec-l">
          <h2>待你决定${pendingTotal > 0 ? `<span class="ops-sec-cnt num">（${pendingTotal}）</span>` : ''}</h2>
          <span class="sec-sub">${pendingTotal > 0 ? '一次性决策 · 选「换号」后自动移除该号今日发帖' : '今日异常账号已全部决策'}</span>
        </div>
      </div>
      <div class="panel ops-dec-panel">${groupRows}${hotRows}</div>
    </section>`;
  }

  function renderRescueDrawer(wb) {
    if (!state.drawerGroupKey) return '';
    const groups = resolveRescueGroups(wb);
    const group = groups.find(g => g.key === state.drawerGroupKey);
    if (!group) return '';

    const isAbandon = group.decision === 'consider_abandon';
    const allSuspects = group.items.flatMap(it => (it.asset.suspectPosts || []).map(p => ({ ...p, ownerName: it.displayName })));

    const acctsHtml = group.items.map(item => {
      const dec = item.decisionStatus || '';
      const hJson = esc(JSON.stringify([item.handle]));
      const deducts = (item.health?.deductions || []).slice(0, 3).map(d => `-${d.points} ${d.label}`).join(' · ');
      return `<div class="ops-drw-acct ${dec ? 'is-decided' : ''}">
        <div class="ops-drw-acct-top">
          <div class="ops-drw-acct-id">
            <a href="#/posts/${encodeURIComponent(item.handle)}" class="ops-dec-acct">${esc(item.displayName)}</a>
            <span class="ops-health-inline">${healthRing(item.health.score, 'red', 18)}<b class="num">${item.health.score}</b></span>
            <span class="ops-meta-txt num">${item.followers != null ? `${item.followers} 粉` : '未知粉'}</span>
          </div>
          <div class="ops-drw-acct-btns">
            ${dec === 'abandon'
              ? `<span class="ops-dec-state muted">已选换号</span><button class="ops-link-btn" type="button" data-ops-decide="clear" data-handles="${hJson}">撤销</button>`
              : dec === 'rescue'
                ? `<span class="ops-dec-state ok">已选救仓</span><button class="ops-link-btn" type="button" data-ops-decide="clear" data-handles="${hJson}">撤销</button>`
                : `${isAbandon ? `<button class="ops-mini-btn bad" type="button" data-ops-decide="abandon" data-handles="${hJson}">换号</button>` : ''}<button class="ops-mini-btn ok" type="button" data-ops-decide="rescue" data-handles="${hJson}">${isAbandon ? '继续救' : '开始救'}</button>`}
          </div>
        </div>
        ${deducts ? `<div class="ops-why" style="font-size:var(--fs-micro);margin-top:4px">${esc(deducts)}</div>` : ''}
      </div>`;
    }).join('');

    const suspectsHtml = allSuspects.length
      ? `<div class="ops-drw-sec">
          <div class="ops-drw-hd">近 7 天优先核查帖（${allSuspects.length} 条）</div>
          <div class="ops-suspect-box">${allSuspects.map(p => `
            <div class="ops-suspect-row">
              <a href="#/post/${encodeURIComponent(p.postId)}">${group.items.length > 1 ? `<span class="ops-sus-acct">${esc(p.ownerName)}</span>` : ''}${esc(p.text)}</a>
              <span class="ops-meta-txt" style="flex:none;font-size:var(--fs-micro)">${p.flags?.length ? esc(p.flags.join(' · ')) : `浏览 ${p.impressions ?? '—'}`}</span>
            </div>`).join('')}
          </div>
        </div>`
      : '';

    return `<div class="ops-drawer-mask" id="ops-drawer-mask" role="dialog" aria-modal="true" aria-label="异常处理详情">
      <div class="ops-drawer">
        <div class="ops-drawer-hd">
          <div>
            <h3>${esc(group.actionText)}</h3>
            <div class="ops-why" style="font-size:var(--fs-meta);margin-top:2px">${esc(group.reasonText)}</div>
          </div>
          <button type="button" class="ico-btn" id="ops-drawer-close" aria-label="关闭抽屉">${ico('x', { size: 16 })}</button>
        </div>
        <div class="ops-drawer-body">
          <div class="ops-drw-sec">
            <div class="ops-drw-hd">涉及账号（${group.items.length} 个 · 可单独决策）</div>
            <div class="ops-drw-accts">${acctsHtml}</div>
          </div>
          ${group.rescueSteps?.length ? `<div class="ops-drw-sec">
            <div class="ops-drw-hd">3 步恢复与止损剧本</div>
            <ol class="ops-step-list">${group.rescueSteps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
          </div>` : ''}
          ${suspectsHtml}
        </div>
      </div>
    </div>`;
  }

  function renderSlotRow(slot, { showSkipTag = false } = {}) {
    const m = slot.opsMeta || {};
    const timeTip = [
      slot.windowRange ? `建议窗口：${slot.windowRange}` : '',
      m.weightTier ? `权重档位：${m.weightTier}` : '',
      slot.source ? `排期来源：${slot.source}` : '',
    ].filter(Boolean).join('\n');

    const pendingAbandon = m.pendingDecision === 'consider_abandon';
    const instructionHtml = pendingAbandon
      ? `<a class="ops-jump-dec" href="#ops-decisions" data-scroll-to="ops-decisions">待决定换号 ↑</a><span class="ops-why"> · 选「换号」后本条发帖将自动移除</span>`
      : formatActionLine(m.dailyHint || '保持内容垂直 · 同号间隔 ≥ 1 小时');

    const nextBadge = slot.isNext
      ? `<span class="ops-next-pill">下一条${slot.minutesUntil != null ? ` · ${esc(formatDuration(slot.minutesUntil))}` : ''}</span>`
      : '';
    const skippedTag = showSkipTag && slot.done && slot.doneNote === 'skipped'
      ? '<span class="b-tag">已跳过</span>'
      : '';

    return `<div class="ops-tl-row ${slot.done ? 'is-done' : ''} ${slot.isNext ? 'is-next' : ''} ${slot.isOverdue ? 'is-overdue' : ''}"${slot.isNext ? ' id="ops-next-task"' : ''}>
      <button class="ops-chk ${slot.done ? 'on' : ''}" type="button" data-ops-checkin="1" data-handle="${esc(slot.handle)}" data-task-type="post" data-slot-key="${esc(slot.slotKey)}" data-done="${slot.done ? '0' : '1'}" aria-label="完成打卡">${slot.done ? ico('check', { size: 12, stroke: 2.4 }) : ''}</button>
      <div class="ops-tl-time" ${timeTip ? `data-tip="${esc(timeTip)}"` : ''}>
        <b class="mono-num">${esc(slot.recommendedTime)}</b>
      </div>
      <div class="ops-tl-who">
        <a href="#/posts/${encodeURIComponent(slot.handle)}"><b>${esc(slot.displayName)}</b></a>
        <span class="ops-meta-txt num">第 ${slot.postIndex}/${slot.accountQuota || 1} 帖</span>
      </div>
      <div class="ops-tl-action">${instructionHtml}</div>
      <div class="ops-tl-end">${nextBadge}${skippedTag}</div>
    </div>`;
  }

  function renderWarmingRow(w) {
    const totalDays = w.warmingDaysTotal || 5;
    const tipText = `绑定策略：${w.sopName || '默认养号策略'}`;
    return `<div class="ops-tl-row is-warming ${w.done ? 'is-done' : ''}">
      <button class="ops-chk ${w.done ? 'on' : ''}" type="button" data-ops-checkin="1" data-handle="${esc(w.handle)}" data-task-type="warming" data-slot-key="daily" data-done="${w.done ? '0' : '1'}" aria-label="完成养号打卡">${w.done ? ico('check', { size: 12, stroke: 2.4 }) : ''}</button>
      <div class="ops-tl-time" data-tip="${esc(tipText)}">
        <b class="ops-allday">全天</b>
      </div>
      <div class="ops-tl-who">
        <a href="#/posts/${encodeURIComponent(w.handle)}"><b>${esc(w.displayName)}</b></a>
        <span class="ops-meta-txt num">养号第 ${w.warmingDay}/${totalDays} 天</span>
      </div>
      <div class="ops-tl-action">${formatActionLine(w.warmingGuide)}</div>
      <div class="ops-tl-end"><span class="b-tag" data-tip="${esc(tipText)}">养号</span></div>
    </div>`;
  }

  function renderTimelineBlock(wb) {
    const slots = wb.todaySlots || [];
    const warming = wb.warmingQueue || [];
    const colAudit = wb.collisionAudit;

    const overdueSlots = slots.filter(s => !s.done && s.isOverdue);
    const upcomingSlots = slots.filter(s => !s.done && !s.isOverdue);
    const doneSlots = slots.filter(s => s.done);
    const pendingWarming = warming.filter(w => !w.done);
    const doneWarming = warming.filter(w => w.done);

    const timelineTotal = slots.length + warming.length;
    const timelineDone = doneSlots.length + doneWarming.length;

    const collisionBanner = colAudit && colAudit.totalCollisions > 0
      ? `<div class="ops-soft-banner warn">${ico('triangle-alert', { size: 14 })}<span>${esc(colAudit.summary)} · 实操请单窗口串行（开一关一）</span></div>`
      : '';

    const overdueJson = esc(JSON.stringify(overdueSlots.map(s => ({ handle: s.handle, taskType: 'post', slotKey: s.slotKey }))));
    const overdueSection = overdueSlots.length
      ? `<div class="ops-overdue-box ${state.overdueOpen ? 'is-open' : ''}">
          <div class="ops-overdue-hd">
            <button type="button" class="ops-overdue-toggle" id="ops-overdue-toggle">
              ${ico('triangle-alert', { size: 14 })}
              <span class="ops-act">已过点 ${overdueSlots.length} 条</span>
              <span class="ops-why">（可展开补发，或直接跳过）</span>
              ${ico('chevron-down', { size: 14, cls: state.overdueOpen ? 'is-open' : '' })}
            </button>
            <button type="button" class="ops-link-btn" id="ops-skip-overdue" data-overdue-items="${overdueJson}">全部跳过</button>
          </div>
          ${state.overdueOpen ? `<div class="ops-tl-list ops-overdue-list">${overdueSlots.map(s => renderSlotRow(s)).join('')}</div>` : ''}
        </div>`
      : '';

    const nowLine = slots.length
      ? `<div class="ops-now-line" aria-label="当前时间">
          <span class="onl-dot"></span>
          <span class="onl-txt mono-num">现在 ${esc(wb.nowTimeSh || '')}</span>
          <span class="onl-bar"></span>
        </div>`
      : '';

    const activeRowsHtml = [
      ...upcomingSlots.map(s => renderSlotRow(s)),
      ...pendingWarming.map(w => renderWarmingRow(w)),
    ].join('');

    const doneRowsHtml = [
      ...doneSlots.map(s => renderSlotRow(s, { showSkipTag: true })),
      ...doneWarming.map(w => renderWarmingRow(w)),
    ].join('');

    const emptyHtml = !timelineTotal
      ? '<div class="empty" style="height:100px">今天暂无发帖或养号任务</div>'
      : (!activeRowsHtml && !overdueSlots.length && doneRowsHtml
        ? '<div class="ops-all-done-hint">今日时间轴任务已全部完成</div>'
        : '');

    return `<section class="ops-section" id="ops-timeline">
      <div class="sec sec-ico">
        <div class="sec-l">
          <h2>今日时间轴</h2>
          <span class="sec-sub num">已完成 ${timelineDone} / ${timelineTotal}</span>
        </div>
        <div class="sec-r"><button class="btn sm" type="button" id="ops-reseed">${ico('refresh-cw', { size: 13 })}<span>重新错峰</span></button></div>
      </div>
      <div class="panel ops-tl-panel">
        ${collisionBanner}
        ${overdueSection}
        ${nowLine}
        ${activeRowsHtml ? `<div class="ops-tl-list">${activeRowsHtml}</div>` : ''}
        ${emptyHtml}
        ${doneRowsHtml ? `<div class="ops-tl-done-group"><div class="ops-tl-done-hd">已完成 / 已跳过（${doneSlots.length + doneWarming.length}）</div><div class="ops-tl-list">${doneRowsHtml}</div></div>` : ''}
      </div>
    </section>`;
  }

  function renderSopLabBlock(wb) {
    const templates = wb.templates || [];
    const comparison = wb.sopComparison || [];
    const allExps = wb.experiments || [];
    const accounts = Object.values(wb.opsMap || {});
    const filteredExps = state.expFilter === 'all' ? allExps : allExps.filter(e => e.verdict === state.expFilter);
    const editingSop = state.editingSopId ? templates.find(t => t.id === state.editingSopId) : null;

    const sopForm = state.sopFormOpen
      ? `<div class="ops-sub-form">
          <div class="ops-sub-hd" style="margin-bottom:10px">${editingSop ? `编辑 SOP：${esc(editingSop.name)}` : '新建自定义 SOP 策略模板'}</div>
          <div class="ops-calib-grid">
            <div><label class="lab">策略名称</label><input class="inp" id="sop-name" value="${esc(editingSop?.name || '')}" placeholder="如：实验A-短剧日2更"></div>
            <div><label class="lab">养号周期（天）</label><input class="inp" type="number" min="1" max="60" id="sop-warm-days" value="${editingSop?.warmingDays ?? 5}"></div>
            <div><label class="lab">爬坡日更配额</label><input class="inp" type="number" min="1" max="4" id="sop-q-grow" value="${editingSop?.quotas?.growing ?? 1}"></div>
            <div><label class="lab">放量日更配额</label><input class="inp" type="number" min="1" max="6" id="sop-q-scale" value="${editingSop?.quotas?.scaling ?? 2}"></div>
            <div><label class="lab">外链解锁粉丝线</label><input class="inp" type="number" min="200" max="50000" id="sop-link-fans" value="${editingSop?.linkUnlockFollowers ?? 2000}"></div>
            <div><label class="lab">核心变量说明</label><input class="inp" id="sop-var-note" value="${esc(editingSop?.variableNote || '')}" placeholder="本次控制了哪个变量？"></div>
          </div>
          <div style="margin-top:10px"><label class="lab">执行步骤（每行一步）</label><textarea class="inp" id="sop-steps" rows="3" style="height:auto;padding:8px 10px">${esc((editingSop?.steps || []).join('\n'))}</textarea></div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
            ${editingSop && !editingSop.builtin ? `<button class="btn" type="button" data-sop-delete="${esc(editingSop.id)}" style="color:var(--crit)">删除模板</button>` : ''}
            <button class="btn" type="button" id="sop-form-cancel">取消</button>
            <button class="btn pri" type="button" id="sop-form-save">保存 SOP</button>
          </div>
        </div>`
      : '';

    const expForm = state.expFormOpen
      ? `<div class="ops-sub-form">
          <div class="ops-sub-hd" style="margin-bottom:10px">记录一次变量实验或踩坑（自动抓拍当下 7 天基线）</div>
          <div class="ops-calib-grid">
            <div><label class="lab">关联账号</label><select class="inp" id="exp-handle">
              <option value="_global">全局经验 / 通用避坑</option>
              ${accounts.map(a => `<option value="${esc(a.handle)}">${esc(a.displayName)} (@${esc(a.handle)})</option>`).join('')}
            </select></div>
            <div><label class="lab">初始状态</label><select class="inp" id="exp-verdict">
              <option value="watching">观察中（等待 3~14 天回测）</option>
              <option value="pitfall">直接收入避坑录（已确认死路）</option>
              <option value="effective">直接收入有效因子</option>
            </select></div>
          </div>
          <div style="margin-top:10px"><label class="lab">改动内容（具体改了什么参数 / 踩了什么坑）</label><input class="inp" id="exp-summary" placeholder="如：日更从 1 条提至 3 条并首次正文挂直链"></div>
          <div style="margin-top:10px"><label class="lab">复盘备注（可选）</label><input class="inp" id="exp-note" placeholder="一句话记录原因或注意事项"></div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
            <button class="btn" type="button" id="exp-form-cancel">取消</button>
            <button class="btn pri" type="button" id="exp-form-save">记录并抓拍基线</button>
          </div>
        </div>`
      : '';

    const cmpRows = comparison.map(s => `<tr>
      <td><b>${esc(s.sopName)}</b>${s.variableNote ? `<div class="fine">${esc(s.variableNote)}</div>` : ''}</td>
      <td class="n">${s.accountCount}</td>
      <td class="n">${s.avgHealth == null ? '—' : `${s.avgHealth}分`}</td>
      <td class="n">${s.redCount > 0 ? `<span style="color:var(--crit);font-weight:600">${s.redCount}</span>` : '0'}</td>
      <td class="n">${s.medianViews30d == null ? '—' : s.medianViews30d.toLocaleString('en-US')}</td>
      <td class="n">${s.avgBmPermille == null ? '—' : `${s.avgBmPermille}‰`}</td>
      <td class="n">${s.avgDeepShare == null ? '—' : `${s.avgDeepShare}%`}</td>
      <td class="n">${s.totalGrowth7d == null ? '—' : `${s.totalGrowth7d > 0 ? '+' : ''}${s.totalGrowth7d}`}</td>
      <td style="text-align:right"><button class="btn sm" type="button" data-sop-edit="${esc(s.sopId)}">编辑</button></td>
    </tr>`).join('');

    const verdictLabel = { watching: '观察中', effective: '已确认有效', pitfall: '确认踩坑', noise: '偶然噪音' };
    const expRows = filteredExps.length
      ? filteredExps.map(e => {
        const bV = e.baseline?.medianViews7d ?? e.baseline?.medianViews30d ?? '—';
        const cV = e.current?.medianViews ?? '—';
        const sigCls = e.autoSignal === 'suspected_pitfall' ? 'red' : (e.autoSignal === 'suspected_effective' ? 'green' : '');
        const srcBadge = e.source === 'auto'
          ? `${ico('bot', { size: 12 })}<span>自动捕获</span>`
          : `${ico('pen-line', { size: 12 })}<span>人工</span>`;
        return `<div class="ops-exp-row ${esc(e.verdict)}">
          <div class="ops-exp-hd">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="b-tag">${srcBadge}</span>
              <b>${esc(e.displayName)}</b>
              <span class="fine mono-num" style="margin:0">${esc(e.day)}（已过 ${esc(e.daysElapsed)} 天）</span>
              <span class="ops-verdict-chip ${esc(e.verdict)}">${esc(verdictLabel[e.verdict] || e.verdict)}</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${e.verdict !== 'effective' ? `<button class="ops-mini-btn ok" type="button" data-exp-verdict="${esc(e.id)}" data-verdict="effective">${ico('check', { size: 12 })}<span>确认有效</span></button>` : ''}
              ${e.verdict !== 'pitfall' ? `<button class="ops-mini-btn bad" type="button" data-exp-verdict="${esc(e.id)}" data-verdict="pitfall">${ico('x', { size: 12 })}<span>收入避坑</span></button>` : ''}
              ${e.verdict !== 'noise' ? `<button class="ops-mini-btn" type="button" data-exp-verdict="${esc(e.id)}" data-verdict="noise">忽略噪音</button>` : ''}
              <button class="ops-mini-btn" type="button" data-exp-del="${esc(e.id)}" title="删除记录">删</button>
            </div>
          </div>
          <div class="ops-exp-body"><b>${esc(e.changeSummary)}</b></div>
          <div class="ops-exp-meta">
            <span>基线 → 当前：中位浏览 <b class="num">${esc(bV)} → ${esc(cV)}</b> · 健康度 <b class="num">${esc(e.baseline?.healthScore ?? '—')} → ${esc(e.current?.healthScore ?? '—')}</b></span>
            ${e.verdict === 'watching' ? `<span class="ops-sig ${sigCls}">${esc(e.autoSignalText)}</span>` : ''}
          </div>
          ${e.verdictNote ? `<div class="fine" style="margin:4px 0 0;color:var(--t1)">复盘结论：${esc(e.verdictNote)}</div>` : ''}
        </div>`;
      }).join('')
      : '<div class="empty" style="height:80px">暂无符合条件的实验/避坑记录。切换账号 SOP、系统捕获到行为突变或手动登记后会出现在这里。</div>';

    const pitfallCnt = allExps.filter(e => e.verdict === 'pitfall').length;
    const effCnt = allExps.filter(e => e.verdict === 'effective').length;

    return `<details class="panel bench-fold ops-section" id="ops-lab-fold" ${state.labOpen ? 'open' : ''}>
      <summary>
        <div class="bench-fold-head">
          ${icoBox('flask-conical', '', 15)}
          <h3>SOP 策略对照 & 避坑实验室</h3>
          <div class="bench-fold-stats">
            <span>${templates.length} 套 SOP</span>
            <span>避坑录 ${pitfallCnt} 条</span>
            <span>有效因子 ${effCnt} 条</span>
            ${wb.counts.suspectedPitfallCount ? `<span class="danger-stat">${wb.counts.suspectedPitfallCount} 条疑似死路待确认</span>` : ''}
          </div>
        </div>
      </summary>
      <div class="bench-fold-body">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn sm" type="button" id="ops-new-sop">${ico('plus', { size: 13 })}<span>新建 SOP 模板</span></button>
            <button class="btn sm" type="button" id="ops-new-exp">${ico('plus', { size: 13 })}<span>记一次变量实验</span></button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn sm" type="button" id="ops-copy-playbook">${ico('copy', { size: 13 })}<span>复制 SOP 与避坑录</span></button>
            <a class="btn sm pri" href="/api/ops/export-playbook?download=1">${ico('download', { size: 13 })}<span>下载 Markdown 手册</span></a>
          </div>
        </div>
        ${sopForm}
        ${expForm}
        <div class="ops-sub-hd" style="margin:6px 0 8px">策略分组实测对照（控制变量回测）</div>
        <div class="tw"><table><thead><tr><th>SOP 策略</th><th class="n">账号数</th><th class="n">均健康度</th><th class="n">红牌</th><th class="n">30天中位浏览</th><th class="n">藏‰</th><th class="n">深互动</th><th class="n">7天涨粉</th><th></th></tr></thead><tbody>${cmpRows}</tbody></table></div>
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin:18px 0 10px">
          <div class="ops-sub-hd" style="margin:0">双线抓拍实验与避坑录（自动捕获行为突变 + 人工记录）</div>
          <div class="ctabs" style="margin:0">
            ${[['all', '全部'], ['watching', '观察中'], ['pitfall', '避坑录'], ['effective', '有效因子']].map(([k, t]) => `<button class="ct ${state.expFilter === k ? 'on' : ''}" type="button" data-exp-filter="${k}">${t}</button>`).join('')}
          </div>
        </div>
        <div class="ops-exp-list">${expRows}</div>
      </div>
    </details>`;
  }

  function renderPage(S, renderFn) {
    if (typeof renderFn === 'function') lastRenderFn = renderFn;
    if (!state.wb && !state.loading && !state.error) {
      ensureLoaded(renderFn, false);
      return `<div class="panel"><div class="empty" style="height:40vh">正在加载今日运营工作台…</div></div>`;
    }
    if (state.error && !state.wb) {
      return `<div class="panel"><div class="empty" style="height:36vh">${esc(state.error)}<div style="margin-top:12px"><button class="btn pri" type="button" id="ops-retry-load">重试</button></div></div></div>`;
    }
    const wb = state.wb;
    if (!wb) return `<div class="panel"><div class="empty" style="height:40vh">加载中…</div></div>`;
    const briefing = S?.briefing || wb.briefing;

    return `<div class="ops-wrap">
      ${renderStickyBar(wb)}
      ${renderBriefingBlock(S, briefing)}
      ${renderDecisionsBlock(wb)}
      ${renderTimelineBlock(wb)}
      ${renderSopLabBlock(wb)}
      ${renderRescueDrawer(wb)}
    </div>`;
  }

  let escBound = false;
  let lastRenderFn = null;

  function bindAfter(renderFn) {
    if (typeof renderFn === 'function') lastRenderFn = renderFn;
    const fold = $('#ops-lab-fold');
    if (fold && !fold.dataset.foldBound) {
      fold.dataset.foldBound = '1';
      fold.addEventListener('toggle', () => { state.labOpen = fold.open; });
    }
    if (!escBound && typeof document !== 'undefined') {
      escBound = true;
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.drawerGroupKey) {
          state.drawerGroupKey = '';
          if (typeof lastRenderFn === 'function') lastRenderFn();
        }
      });
    }
  }

  async function handleClick(event, { render, load }) {
    lastRenderFn = render;
    const t = event.target;
    const scrollBtn = t.closest?.('[data-scroll-to]');
    if (scrollBtn) {
      event.preventDefault();
      const targetId = scrollBtn.dataset.scrollTo;
      const el = targetId ? document.getElementById(targetId) : null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('ops-flash');
        void el.offsetWidth;
        el.classList.add('ops-flash');
      }
      return true;
    }
    if (t.closest?.('#ops-briefing-toggle')) {
      state.briefingExpanded = !state.briefingExpanded;
      render();
      return true;
    }
    if (t.closest?.('#ops-overdue-toggle')) {
      state.overdueOpen = !state.overdueOpen;
      render();
      return true;
    }
    const skipOverdueBtn = t.closest?.('#ops-skip-overdue');
    if (skipOverdueBtn) {
      skipOverdueBtn.disabled = true;
      try {
        const items = JSON.parse(skipOverdueBtn.dataset.overdueItems || '[]');
        if (items.length) {
          await window.postJson('/api/ops', {
            action: 'batch_checkin',
            day: state.wb?.today,
            items,
            done: true,
            note: 'skipped',
          });
          state.overdueOpen = false;
          toast(`已跳过 ${items.length} 条过点任务`);
          await ensureLoaded(render, true);
        }
      } catch (err) {
        toast(err.message);
      } finally {
        if (skipOverdueBtn.isConnected) skipOverdueBtn.disabled = false;
      }
      return true;
    }
    const drawerOpenBtn = t.closest?.('[data-ops-drawer]');
    if (drawerOpenBtn) {
      state.drawerGroupKey = drawerOpenBtn.dataset.opsDrawer || '';
      render();
      return true;
    }
    if (t.closest?.('#ops-drawer-close') || t.id === 'ops-drawer-mask') {
      state.drawerGroupKey = '';
      render();
      return true;
    }
    const decideBtn = t.closest?.('[data-ops-decide]');
    if (decideBtn) {
      state.decBusy = true;
      render();
      try {
        const decision = decideBtn.dataset.opsDecide;
        const handles = JSON.parse(decideBtn.dataset.handles || '[]');
        await window.postJson('/api/ops', {
          action: 'rescue_decision',
          day: state.wb?.today,
          handles,
          decision,
        });
        const msg = decision === 'abandon'
          ? `已决定换号（${handles.length} 个号），今日发帖任务已自动移除`
          : (decision === 'rescue' ? `已开始救仓流程（${handles.length} 个号）` : '已撤销决策');
        toast(msg);
        await ensureLoaded(render, true);
      } catch (err) {
        toast(err.message);
      } finally {
        state.decBusy = false;
        render();
      }
      return true;
    }
    const retryBtn = t.closest?.('#ops-retry-load');
    if (retryBtn) {
      await ensureLoaded(render, true);
      return true;
    }
    const reseedBtn = t.closest?.('#ops-reseed');
    if (reseedBtn) {
      state.seed = `${Date.now()}`;
      await ensureLoaded(render, true);
      toast('已重新生成今日错峰时间');
      return true;
    }
    const aiBtn = t.closest?.('#ops-ai-refresh');
    if (aiBtn) {
      state.aiBusy = true;
      render();
      try {
        await window.postJson('/api/ai', { action: 'generate' });
        toast('已生成最新今日 AI 建议');
        invalidate();
        await load();
      } catch (err) {
        toast(err.message);
      } finally {
        state.aiBusy = false;
        render();
      }
      return true;
    }
    const chk = t.closest('[data-ops-checkin]');
    if (chk) {
      chk.disabled = true;
      try {
        await window.postJson('/api/ops', {
          action: 'checkin',
          day: state.wb?.today,
          handle: chk.dataset.handle,
          taskType: chk.dataset.taskType,
          slotKey: chk.dataset.slotKey,
          done: chk.dataset.done === '1',
        });
        await ensureLoaded(render, true);
      } catch (err) {
        toast(err.message);
      } finally {
        if (chk.isConnected) chk.disabled = false;
      }
      return true;
    }
    // 单号详情页校准开关与保存
    const toggleAcct = t.closest('[data-ops-acct-toggle]');
    if (toggleAcct) {
      const h = toggleAcct.dataset.opsAcctToggle;
      state.acctEditHandle = state.acctEditHandle === h ? '' : h;
      render();
      return true;
    }
    if (t.closest('[data-ops-acct-cancel]')) {
      state.acctEditHandle = '';
      render();
      return true;
    }
    const saveAcct = t.closest('[data-ops-acct-save]');
    if (saveAcct) {
      saveAcct.disabled = true;
      try {
        const handle = saveAcct.dataset.opsAcctSave;
        const res = await window.postJson('/api/ops', {
          action: 'account_meta',
          handle,
          sopId: $('#ops-acct-sop')?.value || '',
          stageOverride: $('#ops-acct-stage')?.value || '',
          accountRole: $('#ops-acct-role')?.value || '',
          warmingStart: $('#ops-acct-start')?.value || '',
          isBlueV: Boolean($('#ops-acct-bluev')?.checked),
        });
        state.acctEditHandle = '';
        invalidate();
        toast(res.autoLoggedExp ? '已保存校准，并自动记录一条变量实验基线' : '已保存账号运营校准');
        await load();
      } catch (err) {
        toast(err.message);
      } finally {
        if (saveAcct.isConnected) saveAcct.disabled = false;
      }
      return true;
    }
    // SOP 模板表单
    if (t.closest?.('#ops-new-sop')) {
      state.labOpen = true;
      state.editingSopId = '';
      state.sopFormOpen = !state.sopFormOpen;
      state.expFormOpen = false;
      render();
      return true;
    }
    const editSopBtn = t.closest('[data-sop-edit]');
    if (editSopBtn) {
      state.labOpen = true;
      state.editingSopId = editSopBtn.dataset.sopEdit;
      state.sopFormOpen = true;
      state.expFormOpen = false;
      render();
      return true;
    }
    if (t.closest?.('#sop-form-cancel')) {
      state.sopFormOpen = false;
      state.editingSopId = '';
      render();
      return true;
    }
    const sopSaveBtn = t.closest?.('#sop-form-save');
    if (sopSaveBtn) {
      sopSaveBtn.disabled = true;
      try {
        await window.postJson('/api/ops', {
          action: 'sop_save',
          template: {
            id: state.editingSopId || undefined,
            name: $('#sop-name')?.value || '',
            warmingDays: Number($('#sop-warm-days')?.value || 5),
            quotas: {
              warming: 0,
              growing: Number($('#sop-q-grow')?.value || 1),
              scaling: Number($('#sop-q-scale')?.value || 2),
              recovering: 1,
            },
            linkUnlockFollowers: Number($('#sop-link-fans')?.value || 2000),
            variableNote: $('#sop-var-note')?.value || '',
            steps: ($('#sop-steps')?.value || '').split('\n'),
          },
        });
        state.sopFormOpen = false;
        state.editingSopId = '';
        invalidate();
        toast('SOP 策略已保存');
        await load();
        await ensureLoaded(render, true);
      } catch (err) {
        toast(err.message);
      } finally {
        if (sopSaveBtn.isConnected) sopSaveBtn.disabled = false;
      }
      return true;
    }
    const delSopBtn = t.closest('[data-sop-delete]');
    if (delSopBtn) {
      if (!confirm('确认删除这套自定义 SOP 模板吗？')) return true;
      try {
        await window.postJson('/api/ops', { action: 'sop_delete', id: delSopBtn.dataset.sopDelete });
        state.sopFormOpen = false;
        state.editingSopId = '';
        invalidate();
        toast('已删除自定义 SOP');
        await load();
        await ensureLoaded(render, true);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    // 实验记录表单与定性
    if (t.closest?.('#ops-new-exp')) {
      state.labOpen = true;
      state.expFormOpen = !state.expFormOpen;
      state.sopFormOpen = false;
      render();
      return true;
    }
    if (t.closest?.('#exp-form-cancel')) {
      state.expFormOpen = false;
      render();
      return true;
    }
    const expSaveBtn = t.closest?.('#exp-form-save');
    if (expSaveBtn) {
      expSaveBtn.disabled = true;
      try {
        await window.postJson('/api/ops', {
          action: 'experiment_add',
          handle: $('#exp-handle')?.value || '_global',
          verdict: $('#exp-verdict')?.value || 'watching',
          changeSummary: $('#exp-summary')?.value || '',
          verdictNote: $('#exp-note')?.value || '',
        });
        state.expFormOpen = false;
        toast('已记录并抓拍当下基线');
        await ensureLoaded(render, true);
      } catch (err) {
        toast(err.message);
      } finally {
        if (expSaveBtn.isConnected) expSaveBtn.disabled = false;
      }
      return true;
    }
    const filterBtn = t.closest('[data-exp-filter]');
    if (filterBtn) {
      state.expFilter = filterBtn.dataset.expFilter;
      render();
      return true;
    }
    const verdictBtn = t.closest('[data-exp-verdict]');
    if (verdictBtn) {
      const id = Number(verdictBtn.dataset.expVerdict);
      const verdict = verdictBtn.dataset.verdict;
      let note = '';
      if (verdict === 'pitfall' || verdict === 'effective') {
        const promptText = verdict === 'pitfall' ? '补充一句避坑铁律（可留空直接确定）：' : '补充一句有效经验总结（可留空直接确定）：';
        const input = prompt(promptText, '');
        if (input === null) return true;
        note = input;
      }
      try {
        await window.postJson('/api/ops', { action: 'experiment_verdict', id, verdict, verdictNote: note });
        toast(verdict === 'pitfall' ? '已收入避坑录，并将自动反哺 AI 记忆' : '已更新实验复盘结论');
        await ensureLoaded(render, true);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    const delExpBtn = t.closest('[data-exp-del]');
    if (delExpBtn) {
      if (!confirm('确认删除这条实验记录？')) return true;
      try {
        await window.postJson('/api/ops', { action: 'experiment_delete', id: Number(delExpBtn.dataset.expDel) });
        toast('已删除记录');
        await ensureLoaded(render, true);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if (t.closest?.('#ops-copy-playbook')) {
      try {
        const res = await api('/api/ops/export-playbook');
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(res.markdown);
          toast('已复制完整 SOP 与避坑录（Markdown）');
        } else {
          toast('当前浏览器不支持一键复制，请点击右侧下载 .md');
        }
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    return false;
  }

  window.OpsUI = {
    invalidate,
    renderPage,
    bindAfter,
    renderAccountCard,
    renderMatrixPill,
    handleClick,
  };
})();
