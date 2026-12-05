// 多账号矩阵错峰排期与低频防关联协作规划器（纯只读策略计算，不触发任何外部写操作）。
import { shanghaiDate } from './dates.mjs';

const INACTIVE_STATUSES = new Set(['paused', 'archived', 'removed', 'suspended', 'dead', 'not_found', 'invalid_handle']);
const RISK_ANOMALY_CODES = new Set(['search_hidden', 'suspected_throttle', 'suspended', 'dead', 'not_found']);
const INTERACTION_ACTIONS = [
  '发帖后自然补充一条观点评论（避免空洞夸赞）',
  '先收藏，隔一会儿再留一条轻度讨论评论',
  '顺手点个赞或轻量互动，不紧跟转发',
];
// 无热力图历史时的默认自然活跃小时池（上海时间）
const DEFAULT_ACTIVE_HOURS = [8, 9, 10, 11, 13, 15, 16, 17, 19, 20, 21, 22];

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rng) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function addDaysShanghai(baseDateStr, offsetDays) {
  const baseMs = Date.parse(`${baseDateStr}T04:00:00Z`); // 上海时间 12:00，避免夏令时/跨日偏移
  const target = new Date(baseMs + offsetDays * 86400e3);
  const date = shanghaiDate(target);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short' }).format(target);
  const isWeekend = weekday === 'Sat' || weekday === 'Sun';
  const weekdayCn = { Mon: '周一', Tue: '周二', Wed: '周三', Thu: '周四', Fri: '周五', Sat: '周六', Sun: '周日' }[weekday] || weekday;
  return { date, weekday: weekdayCn, isWeekend };
}

function fmtMinutes(totalMin) {
  const m = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function formatShanghaiTime(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const pick = (t) => parts.find(p => p.type === t)?.value || '';
  return `${Number(pick('month'))}/${Number(pick('day'))} ${pick('hour')}:${pick('minute')}`;
}

// 挑选避开整点（:00 / :30）的自然随机分钟偏移
function pickNaturalMinute(rng) {
  const bands = [
    [4, 26],
    [34, 56],
  ];
  const [lo, hi] = bands[Math.floor(rng() * bands.length)];
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function buildCandidateHours(row, acctHeatmap, matrixHeatmap, isWeekend) {
  const key = isWeekend ? 'weekend' : 'weekday';
  const acctHot = acctHeatmap?.hotWindows?.[key] || [];
  const matHot = matrixHeatmap?.hotWindows?.[key] || [];
  const avoidSet = new Set([
    ...(acctHeatmap?.avoidHours || []).filter(a => a.dayType === (isWeekend ? '周末' : '工作日')).map(a => a.hour),
    ...(matrixHeatmap?.avoidHours || []).filter(a => a.dayType === (isWeekend ? '周末' : '工作日')).map(a => a.hour),
  ]);

  const candidates = [];
  const seen = new Set();
  const pushHour = (hour, source, confidence) => {
    const h = ((hour % 24) + 24) % 24;
    if (seen.has(h) || avoidSet.has(h)) return;
    seen.add(h);
    candidates.push({ hour: h, source, confidence });
  };

  // 1. 优先单号自身热力峰值及 ±1h 邻域
  for (const w of acctHot) {
    pushHour(w.centerHour, '单号热力峰值', w.confidence);
    pushHour(w.centerHour - 1, '单号热力邻域(-1h)', w.confidence);
    pushHour(w.centerHour + 1, '单号热力邻域(+1h)', w.confidence);
  }
  // 2. 补充矩阵大盘热力峰值及 ±1h 邻域（支撑冷启动/少样本账号）
  for (const w of matHot) {
    pushHour(w.centerHour, '矩阵热力峰值', w.confidence);
    pushHour(w.centerHour - 1, '矩阵热力邻域(-1h)', w.confidence);
    pushHour(w.centerHour + 1, '矩阵热力邻域(+1h)', w.confidence);
  }
  // 3. 兜底自然活跃时段（确保账号数多时仍能严格错开）
  for (const h of DEFAULT_ACTIVE_HOURS) {
    pushHour(h, '自然错峰备选时段', 'none');
  }
  return candidates;
}

// 扫描近 7 天真实发帖记录，发现任意两个不同矩阵号在阈值内撞车的情况
function auditRecentCollisions(posts, activeHandleSet, nameByHandle, now, collisionMinutes) {
  const cutoffMs = now.getTime() - 7 * 86400e3;
  const recent = posts
    .filter(p => activeHandleSet.has(p.handle) && Number.isFinite(Date.parse(p.createdAt || '')) && Date.parse(p.createdAt) >= cutoffMs)
    .map(p => ({ ...p, ms: Date.parse(p.createdAt) }))
    .sort((a, b) => a.ms - b.ms);

  const collisions = [];
  for (let i = 0; i < recent.length; i++) {
    for (let j = i + 1; j < recent.length; j++) {
      const gapMin = Math.round((recent[j].ms - recent[i].ms) / 60000);
      if (gapMin > collisionMinutes) break;
      if (recent[i].handle === recent[j].handle) continue;
      collisions.push({
        gapMinutes: gapMin,
        accounts: [
          { handle: recent[i].handle, displayName: nameByHandle.get(recent[i].handle) || `@${recent[i].handle}`, postedAt: formatShanghaiTime(recent[i].createdAt) },
          { handle: recent[j].handle, displayName: nameByHandle.get(recent[j].handle) || `@${recent[j].handle}`, postedAt: formatShanghaiTime(recent[j].createdAt) },
        ],
      });
    }
  }
  return {
    windowDays: 7,
    thresholdMinutes: collisionMinutes,
    totalCollisions: collisions.length,
    summary: collisions.length
      ? `近 7 天共发现 ${collisions.length} 次跨账号发帖撞车（间隔 ≤ ${collisionMinutes} 分钟），建议拉大错峰间隔。`
      : `近 7 天活跃矩阵号之间未发现间隔 ≤ ${collisionMinutes} 分钟的跨号撞车。`,
    events: collisions.slice(0, 15),
  };
}

function classifyAccounts(rows = []) {
  const activeForPosting = [];
  const eligibleForInteraction = [];
  const excluded = [];

  for (const row of rows) {
    if (row.list !== 'matrix') continue;
    const status = String(row.status || 'ok').toLowerCase();
    const isInactive = row.enabled === 0 || row.enabled === false || INACTIVE_STATUSES.has(status);
    if (isInactive) {
      excluded.push({
        handle: row.identity,
        displayName: row.displayName || `@${row.identity}`,
        scope: 'posting_and_interaction',
        reason: `当前状态为「${status}」或未启用，不纳入排期与互动池`,
      });
      continue;
    }
    activeForPosting.push(row);

    const riskCodes = (row.anomalies || [])
      .map(a => a.code)
      .filter(code => RISK_ANOMALY_CODES.has(code));
    if (row.searchVisible === 0 && !riskCodes.includes('search_hidden')) {
      riskCodes.push('search_hidden');
    }
    if (riskCodes.length > 0) {
      excluded.push({
        handle: row.identity,
        displayName: row.displayName || `@${row.identity}`,
        scope: 'interaction_only',
        reason: `命中异常信号（${riskCodes.join(' / ')}），正常排期但移出互动池以防风险连坐`,
      });
    } else {
      eligibleForInteraction.push(row);
    }
  }
  return { activeForPosting, eligibleForInteraction, excluded };
}

export function planMatrixSchedule({
  rows = [],
  posts = [],
  accountAnalytics = {},
  matrixHeatmap = null,
  now = new Date(),
  options = {},
} = {}) {
  const days = Math.min(Math.max(Math.round(Number(options.days) || 7), 1), 14);
  const postsPerAccountPerDay = Math.min(Math.max(Math.round(Number(options.postsPerAccountPerDay) || 1), 1), 3);
  const minGapMinutes = Math.min(Math.max(Math.round(Number(options.minGapMinutes) || 45), 15), 180);
  const collisionMinutes = Math.min(Math.max(Math.round(Number(options.collisionMinutes) || 30), 5), 120);
  const maxInteractionsPerAccountPerWeek = Math.min(Math.max(Math.round(Number(options.maxInteractionsPerAccountPerWeek ?? 2)), 0), 5);
  const pairCooldownDays = Math.min(Math.max(Math.round(Number(options.pairCooldownDays) || 4), 1), 14);

  const today = shanghaiDate(now);
  const seedStr = options.seed != null && String(options.seed).trim()
    ? String(options.seed).trim()
    : `${today}:${days}:${postsPerAccountPerDay}:${minGapMinutes}`;
  const rng = mulberry32(hashSeed(seedStr));

  const { activeForPosting, eligibleForInteraction, excluded } = classifyAccounts(rows);
  const activeHandleSet = new Set(activeForPosting.map(r => r.identity));
  const nameByHandle = new Map(rows.map(r => [r.identity, r.displayName || `@${r.identity}`]));

  const collisionAudit = auditRecentCollisions(posts, activeHandleSet, nameByHandle, now, collisionMinutes);

  const quotaByHandle = options.quotaByHandle || null;
  const metaByHandle = options.metaByHandle || null;

  // 1. 生成未来 N 天的错峰发帖计划
  const postingPlan = [];
  const dailySlotByHandle = new Map(); // date -> Map(handle -> [minuteOfDay])

  const quotaOf = (handle) => {
    if (!quotaByHandle) return postsPerAccountPerDay;
    const raw = quotaByHandle instanceof Map ? quotaByHandle.get(handle) : quotaByHandle[handle];
    if (raw == null) return postsPerAccountPerDay;
    return Math.min(5, Math.max(0, Math.round(Number(raw) || 0)));
  };

  for (let d = 0; d < days; d++) {
    const dayMeta = addDaysShanghai(today, d);
    const assigned = []; // { minute, handle, ... }
    const dayMap = new Map();
    dailySlotByHandle.set(dayMeta.date, dayMap);

    // 构造当天待排任务列表（支持按账号权重分层配额），并随机打散账号顺序，避免每天固定顺序
    const maxQuotaToday = activeForPosting.reduce((m, r) => Math.max(m, quotaOf(r.identity)), 0);
    const tasks = [];
    for (let k = 0; k < maxQuotaToday; k++) {
      for (const row of shuffle(activeForPosting, rng)) {
        const q = quotaOf(row.identity);
        if (k < q) tasks.push({ row, postIndex: k + 1, accountQuota: q });
      }
    }

    const fitsGap = (candidateMin, handle, gap, accountQuota = 1) => {
      const sameHandleMinGap = accountQuota >= 4 ? 90 : (accountQuota >= 3 ? 120 : 180);
      for (const item of assigned) {
        if (Math.abs(item.minute - candidateMin) < gap) return false;
        // 同一账号一天多帖时，按日更频次拉大间隔（至少 90~180 分钟，严守 ≥ 60 分钟底线）
        if (item.handle === handle && Math.abs(item.minute - candidateMin) < sameHandleMinGap) return false;
      }
      return true;
    };

    for (const { row, postIndex, accountQuota } of tasks) {
      const acctHeat = accountAnalytics?.[row.identity]?.hours24 || null;
      const candHours = buildCandidateHours(row, acctHeat, matrixHeatmap, dayMeta.isWeekend);
      // 在前 6 个高优候选中轻度洗牌，保持热力图邻域但每天不死板
      const topPool = shuffle(candHours.slice(0, Math.min(6, candHours.length)), rng);
      const ordered = [...topPool, ...candHours.slice(topPool.length)];

      let chosen = null;
      // 第一轮：严格按 minGapMinutes 在候选小时里随机落点
      for (const cand of ordered) {
        for (let attempt = 0; attempt < 6; attempt++) {
          const minute = cand.hour * 60 + pickNaturalMinute(rng);
          if (fitsGap(minute, row.identity, minGapMinutes, accountQuota)) {
            chosen = { minute, source: cand.source, confidence: cand.confidence, relaxed: false };
            break;
          }
        }
        if (chosen) break;
      }

      // 第二轮：如果全天槽位极度紧张（如 10 号 × 日更 3 帖），在 07:00~23:30 扫一遍可用安全点
      if (!chosen) {
        const fallbackHours = shuffle(Array.from({ length: 17 }, (_, i) => i + 7), rng);
        for (const h of fallbackHours) {
          for (let attempt = 0; attempt < 8; attempt++) {
            const minute = h * 60 + pickNaturalMinute(rng);
            if (fitsGap(minute, row.identity, minGapMinutes, accountQuota)) {
              chosen = { minute, source: '高密度安全错峰槽', confidence: 'none', relaxed: false };
              break;
            }
          }
          if (chosen) break;
        }
      }

      // 第三轮兜底：若总需求超过 24 小时物理上限（slots * minGap > 1080），自动等比放宽间隔并标注 relaxed
      if (!chosen) {
        const relaxedGap = Math.max(15, Math.floor(960 / Math.max(tasks.length, 1)));
        for (let m = 425; m <= 1410; m += 13) {
          if (fitsGap(m, row.identity, relaxedGap, accountQuota)) {
            chosen = { minute: m, source: '物理密集自动放宽错峰', confidence: 'none', relaxed: true };
            break;
          }
        }
        if (!chosen) {
          chosen = { minute: 480 + (assigned.length * 37) % 900, source: '保底错峰槽', confidence: 'none', relaxed: true };
        }
      }

      const meta = metaByHandle
        ? (metaByHandle instanceof Map ? metaByHandle.get(row.identity) : metaByHandle[row.identity])
        : null;
      const slot = {
        handle: row.identity,
        displayName: row.displayName || `@${row.identity}`,
        group: row.group || '',
        postIndex,
        accountQuota,
        minute: chosen.minute,
        recommendedTime: fmtMinutes(chosen.minute),
        windowRange: `${fmtMinutes(chosen.minute - 10)}-${fmtMinutes(chosen.minute + 12)}`,
        source: chosen.source,
        confidence: chosen.confidence,
        relaxed: chosen.relaxed,
        ...(meta ? { opsMeta: meta } : {}),
      };
      assigned.push(slot);
      const list = dayMap.get(row.identity) || [];
      list.push(chosen.minute);
      dayMap.set(row.identity, list);
    }

    assigned.sort((a, b) => a.minute - b.minute);
    const formattedSlots = assigned.map((s, idx) => ({
      handle: s.handle,
      displayName: s.displayName,
      group: s.group,
      postIndex: s.postIndex,
      accountQuota: s.accountQuota,
      recommendedTime: s.recommendedTime,
      windowRange: s.windowRange,
      source: s.source,
      confidence: s.confidence,
      relaxed: s.relaxed,
      gapFromPrevMinutes: idx === 0 ? null : s.minute - assigned[idx - 1].minute,
      ...(s.opsMeta ? { opsMeta: s.opsMeta } : {}),
    }));

    postingPlan.push({
      date: dayMeta.date,
      weekday: dayMeta.weekday,
      dayType: dayMeta.isWeekend ? '周末' : '工作日',
      slots: formattedSlots,
    });
  }

  // 2. 生成低频防关联轻量互动建议（稀疏有向图 + 冷却期 + 杜绝同日双向互评）
  const interactions = [];
  if (eligibleForInteraction.length >= 2 && maxInteractionsPerAccountPerWeek > 0) {
    const pairLastDay = new Map(); // sorted pair key -> dayIndex
    const participationDays = new Map(); // handle -> number[] (参与互动的 dayIndex 列表)

    const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const recentCount7d = (handle, dayIdx) => (participationDays.get(handle) || []).filter(idx => dayIdx - idx < 7).length;
    const recordDay = (handle, dayIdx) => {
      const arr = participationDays.get(handle) || [];
      arr.push(dayIdx);
      participationDays.set(handle, arr);
    };
    // 每天最多安排 floor(健康账号数 / 4) 次轻量互动（10 个号 ≈ 每天 1~2 次，保持极低频自然节奏）
    const maxPerDay = Math.max(1, Math.min(3, Math.floor(eligibleForInteraction.length / 4) || 1));

    for (let d = 0; d < days; d++) {
      const dayMeta = addDaysShanghai(today, d);
      const usedToday = new Set();

      // 约 22% 的日期天然轮空（账号少于 5 个时提高轮空概率到 40%），进一步打乱机械节奏
      const skipProb = eligibleForInteraction.length < 5 ? 0.4 : 0.22;
      if (d > 0 && rng() < skipProb) continue;

      const dayTargetCap = Math.max(1, Math.ceil(rng() * maxPerDay));
      let plannedToday = 0;

      // 优先选择近 7 天参与次数最少的账号，保证分布均匀
      const pool = shuffle(eligibleForInteraction, rng).sort(
        (a, b) => recentCount7d(a.identity, d) - recentCount7d(b.identity, d)
      );

      for (const actor of pool) {
        if (plannedToday >= dayTargetCap) break;
        const aId = actor.identity;
        if (usedToday.has(aId)) continue;
        if (recentCount7d(aId, d) >= maxInteractionsPerAccountPerWeek) continue;

        const targetCandidates = shuffle(eligibleForInteraction, rng).filter(t => {
          const tId = t.identity;
          if (tId === aId || usedToday.has(tId)) return false;
          if (recentCount7d(tId, d) >= maxInteractionsPerAccountPerWeek) return false;
          const last = pairLastDay.get(pairKey(aId, tId));
          if (last != null && d - last < pairCooldownDays) return false;
          return true;
        });

        // 优先让不同赛道的账号偶尔跨界轻互动，其次随机
        targetCandidates.sort((t1, t2) => {
          const diff1 = t1.group && actor.group && t1.group !== actor.group ? 0 : 1;
          const diff2 = t2.group && actor.group && t2.group !== actor.group ? 0 : 1;
          if (diff1 !== diff2) return diff1 - diff2;
          return recentCount7d(t1.identity, d) - recentCount7d(t2.identity, d);
        });

        const target = targetCandidates[0];
        if (!target) continue;

        const tId = target.identity;
        const targetPostMins = dailySlotByHandle.get(dayMeta.date)?.get(tId) || [600];
        const baseMin = targetPostMins[Math.floor(rng() * targetPostMins.length)];
        const delayMin = 28 + Math.floor(rng() * 68); // 28~95 分钟随机自然延迟
        const actMin = Math.min(1425, baseMin + delayMin);

        interactions.push({
          date: dayMeta.date,
          weekday: dayMeta.weekday,
          actor: { handle: aId, displayName: actor.displayName || `@${aId}` },
          target: { handle: tId, displayName: target.displayName || `@${tId}` },
          targetPostTime: fmtMinutes(baseMin),
          suggestedDelayMinutes: delayMin,
          suggestedWindow: `${fmtMinutes(Math.max(baseMin + 20, actMin - 8))}-${fmtMinutes(Math.min(1435, actMin + 12))}`,
          action: INTERACTION_ACTIONS[Math.floor(rng() * INTERACTION_ACTIONS.length)],
          oneWayOnly: true,
        });

        usedToday.add(aId);
        usedToday.add(tId);
        recordDay(aId, d);
        recordDay(tId, d);
        pairLastDay.set(pairKey(aId, tId), d);
        plannedToday += 1;
      }
    }
  }

  return {
    timezone: 'Asia/Shanghai',
    generatedForDate: today,
    readOnlyAdvisory: true,
    policy: {
      days,
      postsPerAccountPerDay,
      minGapMinutes,
      collisionMinutes,
      maxInteractionsPerAccountPerWeek,
      pairCooldownDays,
      antiCorrelationRules: [
        `跨号发帖强制错峰 ≥ ${minGapMinutes} 分钟，并自动施加非整点随机分钟抖动`,
        `同一对账号轻量互动后强制冷却 ≥ ${pairCooldownDays} 天，绝不同日双向互评`,
        `单号每周参与矩阵内互动上限 ${maxInteractionsPerAccountPerWeek} 次，含异常/限流/搜索不可见标签的账号自动移出互动池防连坐`,
        '矩阵内部轻量互动仅做冷启动点火，日常 ≥80% 的评论与互动仍应投向外部大 V、同赛道对标号与真实读者，稀释站内关联图谱',
      ],
    },
    accounts: {
      activeForPostingCount: activeForPosting.length,
      eligibleForInteractionCount: eligibleForInteraction.length,
      activeForPosting: activeForPosting.map(r => ({
        handle: r.identity,
        displayName: r.displayName || `@${r.identity}`,
        group: r.group || '',
        status: r.status || 'ok',
      })),
      eligibleForInteraction: eligibleForInteraction.map(r => ({
        handle: r.identity,
        displayName: r.displayName || `@${r.identity}`,
        group: r.group || '',
      })),
      excluded,
    },
    collisionAudit,
    postingPlan,
    interactionPlan: {
      totalScheduled: interactions.length,
      note: eligibleForInteraction.length < 2
        ? '当前健康矩阵账号不足 2 个，暂不生成跨号互动建议。'
        : `已为 ${eligibleForInteraction.length} 个健康矩阵号生成未来 ${days} 天共 ${interactions.length} 次稀疏单向互动建议（已自动隔离风险号与轮空部分日期）。`,
      events: interactions,
    },
  };
}
