// 团队数据聚合引擎：组内总览、周六→周五周报与上周环比、周/月人员与账号排行、健康归因（精准索引查询，无 N+1）。
import { shanghaiDate } from './dates.mjs';
import {
  classifyAccountHealth,
  effectiveAccountType,
  effectiveOwner,
  loadRawTeamRows,
  normalizeTagsList,
} from './team-accounts.mjs';
import { DEFAULT_TEAM_CONFIG } from './team-config.mjs';
import {
  addDaysYmd,
  monthBounds,
  monthBoundsByYm,
  previousMonthWindow,
  previousWeekWindow,
  recentMonthOptions,
  recentWeekOptions,
  shanghaiMidnightIso,
  weekBounds,
  weekBoundsByStart,
} from './week-window.mjs';

const DEFAULT_SELF = DEFAULT_TEAM_CONFIG.selfOwnerName;
const RANK_METRICS = new Set(['impressions', 'followerGrowth', 'postsCount', 'avgImpressions']);

function round1(val) {
  return Math.round(val * 10) / 10;
}

function pctRatio(part, total) {
  if (!total || total <= 0) return 0;
  return round1((part / total) * 100);
}

function pctChange(cur, prev) {
  if (cur == null || prev == null || prev <= 0) return null;
  return round1(((cur - prev) / prev) * 100);
}

function buildMom(cur, prev) {
  return {
    current: cur,
    previous: prev,
    delta: cur != null && prev != null ? cur - prev : null,
    pct: pctChange(cur, prev),
  };
}

function addNullable(sum, val) {
  if (val == null || !Number.isFinite(val)) return sum;
  return (sum ?? 0) + val;
}

function avgNullable(sum, count) {
  if (sum == null || !count || count <= 0) return null;
  return Math.round(sum / count);
}

function buildCustomDaysWindow(days, now) {
  const today = shanghaiDate(now);
  const from = addDaysYmd(today, -(days - 1));
  const until = addDaysYmd(today, 1);
  return {
    kind: 'days',
    key: `${days}d`,
    from,
    to: today,
    until,
    label: `近 ${days} 天`,
    fullLabel: `${from} 至 ${today}（近 ${days} 天）`,
    startIso: shanghaiMidnightIso(from),
    endIso: shanghaiMidnightIso(until),
    inProgress: true,
  };
}

function resolveOverviewWindow(range, now) {
  if (range === 'last_week') return weekBounds(now, { offset: -1 });
  if (range === '30d') return buildCustomDaysWindow(30, now);
  if (range === 'this_month') return monthBounds(now, { offset: 0 });
  return weekBounds(now, { offset: 0 });
}

function normalizeTeamAccount(row, selfOwnerName) {
  const health = classifyAccountHealth(row);
  return {
    handle: row.handle,
    list: row.list,
    isPersonal: row.list === 'matrix',
    owner: effectiveOwner(row, selfOwnerName),
    accountType: effectiveAccountType(row),
    displayName: row.display_name || '',
    addedAt: row.added_at || '',
    tags: normalizeTagsList(row.tags || ''),
    status: row.status || 'pending',
    statusDetail: row.status_detail || '',
    note: row.note || '',
    lastOkAt: row.last_ok_at || null,
    searchVisible: row.search_visible ?? null,
    health: health.bucket,
    healthLabel: health.label,
    healthReasons: health.reasons,
    isFrozen: health.isFrozen,
    isAbnormal: health.isAbnormal,
  };
}

// 过滤历史窗口时尚未入组的账号（added_at > win.to 不计入该历史周期分母与排行）
function accountsInWindow(accounts, win) {
  if (win.inProgress) return accounts;
  return accounts.filter(acc => !acc.addedAt || acc.addedAt <= win.to);
}

function snapOrderCmp(a, b) {
  if (a.fetched_at !== b.fetched_at) return a.fetched_at < b.fetched_at ? -1 : 1;
  return (a.id || 0) - (b.id || 0);
}

// 批量加载指定时间窗口内团队账号的帖子曝光、发帖数、互动、涨粉与按日走势（走复合索引，无全表排序）
function computeWindowMetrics(db, accounts, win, now = new Date(), opts = {}) {
  const scoped = accountsInWindow(accounts, win);
  const today = shanghaiDate(now);
  const trendEnd = win.inProgress && today < win.to ? today : win.to;
  const dailyFilterHandles = opts.dailyFilterHandles instanceof Set ? opts.dailyFilterHandles : null;

  function buildEmptyDailyTrend(dayMap = new Map()) {
    const out = [];
    let cur = win.from;
    let guard = 0;
    while (cur <= trendEnd && guard < 65) {
      const bucket = dayMap.get(cur);
      const postsCount = bucket ? bucket.postsCount : 0;
      const impressions = postsCount === 0 ? 0 : (bucket.hasImpressions ? bucket.impressions : null);
      const [, mm, dd] = cur.split('-');
      out.push({
        date: cur,
        label: `${Number(mm)}/${Number(dd)}`,
        postsCount,
        impressions,
        activeAccounts: bucket ? bucket.handles.size : 0,
      });
      cur = addDaysYmd(cur, 1);
      guard += 1;
    }
    return out;
  }

  if (!scoped.length) {
    return {
      rows: [],
      byHandle: new Map(),
      dailyTrend: buildEmptyDailyTrend(),
      filteredDailyTrend: dailyFilterHandles ? buildEmptyDailyTrend() : null,
    };
  }
  const handleKeys = scoped.map(a => a.handle.toLowerCase());
  const handleSet = new Set(handleKeys);
  const useNarrowSql = Boolean(opts.narrowHandles || scoped.length <= 40);

  let postRows;
  if (useNarrowSql) {
    const placeholders = handleKeys.map(() => '?').join(',');
    postRows = db.prepare(`
      WITH win_posts AS (
        SELECT post_id, handle, kind, created_at
        FROM posts
        WHERE handle COLLATE NOCASE IN (${placeholders})
          AND created_at >= ? AND created_at < ?
          AND kind IN ('original','quote','self_reply')
      ),
      latest AS (
        SELECT ps.post_id, ps.impressions, ps.likes, ps.reposts, ps.replies, ps.quotes, ps.bookmarks,
               ROW_NUMBER() OVER (PARTITION BY ps.post_id ORDER BY ps.fetched_at DESC, ps.id DESC) AS rn
        FROM post_snapshots ps
        INNER JOIN win_posts wp ON wp.post_id = ps.post_id
      )
      SELECT wp.handle, wp.kind, wp.created_at,
             l.impressions, l.likes, l.reposts, l.replies, l.quotes, l.bookmarks
      FROM win_posts wp
      LEFT JOIN latest l ON l.post_id = wp.post_id AND l.rn = 1
    `).all(...handleKeys, win.startIso, win.endIso);
  } else {
    // 走 posts_created_kind(created_at, kind, handle) 复合索引，再对命中 post_id 走 post_snaps_post_desc 取最新快照
    postRows = db.prepare(`
      WITH win_posts AS (
        SELECT post_id, handle, kind, created_at
        FROM posts
        WHERE created_at >= ? AND created_at < ?
          AND kind IN ('original','quote','self_reply')
      ),
      latest AS (
        SELECT ps.post_id, ps.impressions, ps.likes, ps.reposts, ps.replies, ps.quotes, ps.bookmarks,
               ROW_NUMBER() OVER (PARTITION BY ps.post_id ORDER BY ps.fetched_at DESC, ps.id DESC) AS rn
        FROM post_snapshots ps
        INNER JOIN win_posts wp ON wp.post_id = ps.post_id
      )
      SELECT wp.handle, wp.kind, wp.created_at,
             l.impressions, l.likes, l.reposts, l.replies, l.quotes, l.bookmarks
      FROM win_posts wp
      LEFT JOIN latest l ON l.post_id = wp.post_id AND l.rn = 1
    `).all(win.startIso, win.endIso);
  }

  const postAgg = new Map();
  const dayAgg = new Map();
  const filteredDayAgg = dailyFilterHandles ? new Map() : null;
  const accumulateDay = (map, dayKey, key, validImp, impVal) => {
    let dayBucket = map.get(dayKey);
    if (!dayBucket) {
      dayBucket = { postsCount: 0, impressions: null, hasImpressions: false, handles: new Set() };
      map.set(dayKey, dayBucket);
    }
    dayBucket.postsCount += 1;
    dayBucket.handles.add(key);
    if (validImp) {
      dayBucket.impressions = (dayBucket.impressions ?? 0) + impVal;
      dayBucket.hasImpressions = true;
    }
  };

  for (const row of postRows) {
    const key = String(row.handle || '').toLowerCase();
    if (!handleSet.has(key)) continue;
    let cur = postAgg.get(key);
    if (!cur) {
      cur = { postsCount: 0, impressions: null, interactions: null, hasImpressions: false };
      postAgg.set(key, cur);
    }
    cur.postsCount += 1;
    const validImp = typeof row.impressions === 'number' && Number.isFinite(row.impressions);
    if (validImp) {
      cur.impressions = (cur.impressions ?? 0) + row.impressions;
      cur.hasImpressions = true;
    }
    const parts = [row.likes, row.reposts, row.replies, row.quotes, row.bookmarks]
      .filter(v => typeof v === 'number' && Number.isFinite(v));
    if (parts.length) {
      cur.interactions = (cur.interactions ?? 0) + parts.reduce((a, b) => a + b, 0);
    }

    const dayKey = shanghaiDate(new Date(row.created_at));
    accumulateDay(dayAgg, dayKey, key, validImp, row.impressions);
    if (filteredDayAgg && dailyFilterHandles.has(key)) {
      accumulateDay(filteredDayAgg, dayKey, key, validImp, row.impressions);
    }
  }

  // 无 ORDER BY 临时 B-Tree：按 (fetched_at, id) 单趟流式归并每个账号的窗口前/首/末快照
  let snapRows;
  if (useNarrowSql) {
    const placeholders = handleKeys.map(() => '?').join(',');
    snapRows = db.prepare(`
      SELECT id, handle, fetched_at, followers
      FROM account_snapshots
      WHERE handle COLLATE NOCASE IN (${placeholders})
        AND fetched_at <= ?
        AND followers IS NOT NULL
    `).all(...handleKeys, win.endIso);
  } else {
    snapRows = db.prepare(`
      SELECT s.id, s.handle, s.fetched_at, s.followers
      FROM watchlist w
      INNER JOIN account_snapshots s ON s.handle COLLATE NOCASE = w.handle
      WHERE (w.list = 'team' OR (w.list = 'matrix' AND IFNULL(w.in_team, 1) = 1))
        AND s.fetched_at <= ?
        AND s.followers IS NOT NULL
    `).all(win.endIso);
  }

  const snapStats = new Map();
  for (const snap of snapRows) {
    const key = String(snap.handle || '').toLowerCase();
    if (!handleSet.has(key)) continue;
    let st = snapStats.get(key);
    if (!st) {
      st = { beforeStart: null, firstInWindow: null, latestInWindow: null, latestAny: null };
      snapStats.set(key, st);
    }
    if (snap.fetched_at <= win.startIso) {
      if (!st.beforeStart || snapOrderCmp(snap, st.beforeStart) > 0) st.beforeStart = snap;
    } else {
      if (!st.firstInWindow || snapOrderCmp(snap, st.firstInWindow) < 0) st.firstInWindow = snap;
      if (!st.latestInWindow || snapOrderCmp(snap, st.latestInWindow) > 0) st.latestInWindow = snap;
    }
    if (!st.latestAny || snapOrderCmp(snap, st.latestAny) > 0) st.latestAny = snap;
  }

  const byHandle = new Map();
  const rows = scoped.map(acc => {
    const key = acc.handle.toLowerCase();
    const p = postAgg.get(key);
    const postsCount = p ? p.postsCount : 0;
    const impressions = postsCount === 0 ? 0 : (p.hasImpressions ? p.impressions : null);
    const interactions = p ? p.interactions : null;
    const engagementRate = impressions != null && impressions > 0 && interactions != null
      ? round1((interactions / impressions) * 100)
      : null;

    const st = snapStats.get(key);
    const currentFollowers = st?.latestAny?.followers ?? null;
    let followerGrowth = null;
    // 严格校验：必须在窗口内有新快照才可计算涨粉，否则视为「未获取」(null)
    if (st?.latestInWindow) {
      if (st.beforeStart) {
        followerGrowth = st.latestInWindow.followers - st.beforeStart.followers;
      } else if (st.firstInWindow && st.firstInWindow.fetched_at !== st.latestInWindow.fetched_at) {
        followerGrowth = st.latestInWindow.followers - st.firstInWindow.followers;
      }
    }

    const isNewInWindow = Boolean(acc.addedAt && acc.addedAt >= win.from && acc.addedAt <= win.to);
    const item = {
      ...acc,
      postsCount,
      impressions,
      interactions,
      engagementRate,
      followers: currentFollowers,
      followerGrowth,
      isNewInWindow,
    };
    byHandle.set(key, item);
    return item;
  });

  return {
    rows,
    byHandle,
    dailyTrend: buildEmptyDailyTrend(dayAgg),
    filteredDailyTrend: filteredDayAgg ? buildEmptyDailyTrend(filteredDayAgg) : null,
  };
}

function summarizeGroup(rows, extra = {}) {
  const totalAccounts = rows.length;
  let activeCount = 0;
  let warmingCount = 0;
  let frozenCount = 0;
  let abnormalCount = 0;
  let newAccounts = 0;
  let postsCount = 0;
  let postedImpressions = null;
  let impressionValidCount = 0;
  let followerGrowth = null;
  let growthValidCount = 0;
  let totalFollowers = null;

  for (const row of rows) {
    if (row.health === 'active') activeCount += 1;
    else if (row.health === 'warming') warmingCount += 1;
    else if (row.health === 'frozen') frozenCount += 1;
    if (row.isAbnormal) abnormalCount += 1;
    if (row.isNewInWindow) newAccounts += 1;
    postsCount += row.postsCount;
    if (!row.isFrozen && row.impressions != null) impressionValidCount += 1;
    if (row.postsCount > 0) {
      postedImpressions = addNullable(postedImpressions, row.impressions);
    }
    if (row.followerGrowth != null) growthValidCount += 1;
    followerGrowth = addNullable(followerGrowth, row.followerGrowth);
    totalFollowers = addNullable(totalFollowers, row.followers);
  }

  // 有发帖但全部曝光未获取时保持 null，绝不被同组未发帖账号的 0 吞掉
  const impressions = postsCount === 0 ? 0 : postedImpressions;
  const operatingAccounts = totalAccounts - frozenCount;
  const impDenom = impressionValidCount > 0 ? impressionValidCount : operatingAccounts;

  return {
    ...extra,
    totalAccounts,
    operatingAccounts,
    activeCount,
    warmingCount,
    frozenCount,
    abnormalCount,
    activeRate: pctRatio(activeCount, totalAccounts),
    frozenRate: pctRatio(frozenCount, totalAccounts),
    newAccounts,
    postsCount,
    avgPosts: operatingAccounts > 0 ? round1(postsCount / operatingAccounts) : 0,
    impressions,
    avgImpressions: avgNullable(impressions, impDenom),
    followerGrowth,
    avgFollowerGrowth: avgNullable(followerGrowth, growthValidCount),
    totalFollowers,
  };
}

function groupRowsBy(rows, keyFn, labelField) {
  const buckets = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    const list = buckets.get(key) || [];
    list.push(row);
    buckets.set(key, list);
  }
  const out = [];
  for (const [key, list] of buckets.entries()) {
    out.push(summarizeGroup(list, { [labelField]: key }));
  }
  return out;
}

function sortByImpressionsDesc(list, nameField) {
  return [...list].sort((a, b) => {
    const ai = a.impressions ?? -1;
    const bi = b.impressions ?? -1;
    if (bi !== ai) return bi - ai;
    if ((b.followerGrowth ?? -1e15) !== (a.followerGrowth ?? -1e15)) {
      return (b.followerGrowth ?? -1e15) - (a.followerGrowth ?? -1e15);
    }
    if (b.postsCount !== a.postsCount) return b.postsCount - a.postsCount;
    return String(a[nameField] || '').localeCompare(String(b[nameField] || ''), 'zh-CN');
  });
}

// 1. 组内账号总体情况（总 / 成员 / 账号类型 / 单账号 / 按日走势）
export function loadTeamOverview(db, { selfOwnerName = DEFAULT_SELF, range = 'this_week', now = new Date() } = {}) {
  const win = resolveOverviewWindow(range, now);
  const rawAccounts = loadRawTeamRows(db, { includeInactive: false }).map(r => normalizeTeamAccount(r, selfOwnerName));
  const { rows, dailyTrend } = computeWindowMetrics(db, rawAccounts, win, now);
  const byOwner = sortByImpressionsDesc(groupRowsBy(rows, r => r.owner, 'owner'), 'owner');
  const byAccountType = sortByImpressionsDesc(groupRowsBy(rows, r => r.accountType, 'accountType'), 'accountType');
  const summary = {
    ...summarizeGroup(rows),
    ownerCount: byOwner.length,
    accountTypeCount: byAccountType.length,
  };

  return {
    range: ['this_week', 'last_week', '30d', 'this_month'].includes(range) ? range : 'this_week',
    window: win,
    summary,
    dailyTrend,
    byOwner,
    byAccountType,
    accounts: sortByImpressionsDesc(rows, 'handle'),
  };
}

function attachGroupMom(curGroups, prevGroups, keyField) {
  const prevMap = new Map(prevGroups.map(g => [g[keyField], g]));
  return curGroups.map(g => {
    const p = prevMap.get(g[keyField]);
    return {
      ...g,
      mom: {
        impressions: buildMom(g.impressions, p ? p.impressions : null),
        postsCount: buildMom(g.postsCount, p ? p.postsCount : 0),
        followerGrowth: buildMom(g.followerGrowth, p ? p.followerGrowth : null),
        newAccounts: buildMom(g.newAccounts, p ? p.newAccounts : 0),
      },
    };
  });
}

function countHealthReasons(list, { excludeWarmingTag = false } = {}) {
  const map = new Map();
  for (const acc of list) {
    for (const reason of acc.healthReasons || []) {
      if (excludeWarmingTag && reason === '养号阶段') continue;
      map.set(reason, (map.get(reason) || 0) + 1);
    }
  }
  return [...map.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
}

// 2. 团队每周数据情况（周六→周五 + 账号盘点 + 曝光/发帖/涨粉 + 上周环比）
export function loadTeamWeeklyReport(db, {
  selfOwnerName = DEFAULT_SELF,
  weekStart = '',
  mode = 'last_full',
  now = new Date(),
} = {}) {
  const win = weekStart
    ? weekBoundsByStart(weekStart, now)
    : weekBounds(now, { offset: mode === 'current' ? 0 : -1 });
  const prevWin = previousWeekWindow(win, now);

  const rawAccounts = loadRawTeamRows(db, { includeInactive: false }).map(r => normalizeTeamAccount(r, selfOwnerName));
  const cur = computeWindowMetrics(db, rawAccounts, win, now);
  const prev = computeWindowMetrics(db, rawAccounts, prevWin, now);

  const curSummary = summarizeGroup(cur.rows);
  const prevSummary = summarizeGroup(prev.rows);

  const curByOwner = sortByImpressionsDesc(groupRowsBy(cur.rows, r => r.owner, 'owner'), 'owner');
  const prevByOwner = groupRowsBy(prev.rows, r => r.owner, 'owner');
  const byOwner = attachGroupMom(curByOwner, prevByOwner, 'owner');

  const curByType = sortByImpressionsDesc(groupRowsBy(cur.rows, r => r.accountType, 'accountType'), 'accountType');
  const prevByType = groupRowsBy(prev.rows, r => r.accountType, 'accountType');
  const byAccountType = attachGroupMom(curByType, prevByType, 'accountType');

  const accounts = sortByImpressionsDesc(cur.rows, 'handle').map(row => {
    const p = prev.byHandle.get(row.handle.toLowerCase());
    return {
      ...row,
      prevImpressions: p ? p.impressions : null,
      prevPostsCount: p ? p.postsCount : 0,
      prevFollowerGrowth: p ? p.followerGrowth : null,
      mom: {
        impressions: buildMom(row.impressions, p ? p.impressions : null),
        postsCount: buildMom(row.postsCount, p ? p.postsCount : 0),
        followerGrowth: buildMom(row.followerGrowth, p ? p.followerGrowth : null),
      },
    };
  });

  return {
    window: win,
    prevWindow: prevWin,
    weekOptions: recentWeekOptions(now, 12),
    inventory: {
      total: curSummary.totalAccounts,
      operating: curSummary.operatingAccounts,
      active: curSummary.activeCount,
      warming: curSummary.warmingCount,
      frozen: curSummary.frozenCount,
      abnormal: curSummary.abnormalCount,
      activeRate: curSummary.activeRate,
      frozenRate: curSummary.frozenRate,
      newAccounts: curSummary.newAccounts,
      prevNewAccounts: prevSummary.newAccounts,
      frozenBreakdown: countHealthReasons(cur.rows.filter(r => r.isFrozen)),
      abnormalBreakdown: countHealthReasons(cur.rows.filter(r => r.isAbnormal), { excludeWarmingTag: true }),
    },
    totals: {
      impressions: curSummary.impressions,
      avgImpressions: curSummary.avgImpressions,
      postsCount: curSummary.postsCount,
      avgPosts: curSummary.avgPosts,
      followerGrowth: curSummary.followerGrowth,
      avgFollowerGrowth: curSummary.avgFollowerGrowth,
      mom: {
        impressions: buildMom(curSummary.impressions, prevSummary.impressions),
        postsCount: buildMom(curSummary.postsCount, prevSummary.postsCount),
        followerGrowth: buildMom(curSummary.followerGrowth, prevSummary.followerGrowth),
        newAccounts: buildMom(curSummary.newAccounts, prevSummary.newAccounts),
      },
    },
    byOwner,
    byAccountType,
    accounts,
  };
}

function metricValueOf(item, metric) {
  if (metric === 'avgImpressions') {
    return item.avgImpressions !== undefined ? item.avgImpressions : item.impressions;
  }
  return item[metric];
}

function hasPreviousMetricActivity(item, metric) {
  const val = metricValueOf(item, metric);
  if (val == null || !Number.isFinite(val)) return false;
  if (metric === 'followerGrowth') return true;
  return val > 0 || (item.postsCount || 0) > 0;
}

function rankEntries(curItems, prevItems, keyField, metric) {
  const compare = (a, b) => {
    const av = metricValueOf(a, metric);
    const bv = metricValueOf(b, metric);
    const aHas = av != null && Number.isFinite(av);
    const bHas = bv != null && Number.isFinite(bv);
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (aHas && bHas && bv !== av) return bv - av;
    const ai = a.impressions ?? -1;
    const bi = b.impressions ?? -1;
    if (bi !== ai) return bi - ai;
    if (b.postsCount !== a.postsCount) return b.postsCount - a.postsCount;
    return String(a[keyField] || '').localeCompare(String(b[keyField] || ''), 'zh-CN');
  };

  // 上期仅对有真实活动/数值的项排位，避免新上榜成员得到虚假的垫底 prevRank
  const prevEligible = prevItems.filter(item => hasPreviousMetricActivity(item, metric)).sort(compare);
  const prevRankMap = new Map();
  const prevItemMap = new Map();
  prevEligible.forEach((item, idx) => {
    prevRankMap.set(String(item[keyField]), idx + 1);
  });
  for (const item of prevItems) prevItemMap.set(String(item[keyField]), item);

  const curSorted = [...curItems].sort(compare);
  return curSorted.map((item, idx) => {
    const rank = idx + 1;
    const k = String(item[keyField]);
    const prevRank = prevRankMap.get(k) ?? null;
    const prevItem = prevItemMap.get(k) || null;
    const curMetric = metricValueOf(item, metric);
    const prevMetric = prevItem ? metricValueOf(prevItem, metric) : null;
    return {
      rank,
      prevRank,
      rankDelta: prevRank != null ? prevRank - rank : null,
      metricValue: curMetric ?? null,
      metricMom: buildMom(curMetric ?? null, prevMetric ?? null),
      ...item,
    };
  });
}

// 3. 每周、每月数据排名情况与人员排名（单账号榜支持按 accountType 过滤）
export function loadTeamRankings(db, {
  selfOwnerName = DEFAULT_SELF,
  periodKind = 'week',
  periodKey = '',
  metric = 'impressions',
  accountType = '',
  now = new Date(),
} = {}) {
  const kind = periodKind === 'month' ? 'month' : 'week';
  const safeMetric = RANK_METRICS.has(metric) ? metric : 'impressions';
  const typeFilter = String(accountType || '').trim();

  const win = kind === 'month'
    ? (periodKey ? monthBoundsByYm(periodKey, now) : monthBounds(now, { offset: 0 }))
    : (periodKey ? weekBoundsByStart(periodKey, now) : weekBounds(now, { offset: -1 }));
  const prevWin = kind === 'month' ? previousMonthWindow(win, now) : previousWeekWindow(win, now);

  const rawAccounts = loadRawTeamRows(db, { includeInactive: false }).map(r => normalizeTeamAccount(r, selfOwnerName));
  const cur = computeWindowMetrics(db, rawAccounts, win, now);
  const prev = computeWindowMetrics(db, rawAccounts, prevWin, now);

  const curOwners = groupRowsBy(cur.rows, r => r.owner, 'owner');
  const prevOwners = groupRowsBy(prev.rows, r => r.owner, 'owner');
  const curTypes = groupRowsBy(cur.rows, r => r.accountType, 'accountType');
  const prevTypes = groupRowsBy(prev.rows, r => r.accountType, 'accountType');

  const curAcctRows = typeFilter && typeFilter !== 'all' ? cur.rows.filter(r => r.accountType === typeFilter) : cur.rows;
  const prevAcctRows = typeFilter && typeFilter !== 'all' ? prev.rows.filter(r => r.accountType === typeFilter) : prev.rows;

  return {
    periodKind: kind,
    metric: safeMetric,
    accountType: typeFilter || 'all',
    availableTypes: [...new Set(cur.rows.map(r => r.accountType))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    window: win,
    prevWindow: prevWin,
    periodOptions: kind === 'month' ? recentMonthOptions(now, 6) : recentWeekOptions(now, 12),
    ownerRanking: rankEntries(curOwners, prevOwners, 'owner', safeMetric),
    accountRanking: rankEntries(curAcctRows, prevAcctRows, 'handle', safeMetric === 'avgImpressions' ? 'impressions' : safeMetric),
    typeRanking: rankEntries(curTypes, prevTypes, 'accountType', safeMetric),
  };
}

// 4. 全组冻结与异常账号归因诊断（支持按成员/账号类型筛选，所有聚合与分母严格同口径）
export function loadTeamHealthDetail(db, { selfOwnerName = DEFAULT_SELF, owner = '', accountType = '' } = {}) {
  const ownerFilter = String(owner || '').trim();
  const typeFilter = String(accountType || '').trim();
  const allAccounts = loadRawTeamRows(db, { includeInactive: false }).map(r => normalizeTeamAccount(r, selfOwnerName));
  const rawAccounts = allAccounts.filter(acc => {
    if (ownerFilter && ownerFilter !== 'all' && acc.owner !== ownerFilter) return false;
    if (typeFilter && typeFilter !== 'all' && acc.accountType !== typeFilter) return false;
    return true;
  });
  const frozen = rawAccounts.filter(r => r.isFrozen);
  const abnormal = rawAccounts.filter(r => r.isAbnormal);
  const warming = rawAccounts.filter(r => r.health === 'warming');

  const countReasons = (list) => {
    const map = new Map();
    for (const acc of list) {
      for (const reason of acc.healthReasons) {
        map.set(reason, (map.get(reason) || 0) + 1);
      }
    }
    return [...map.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  };

  const buildBucketSummary = (keyField) => {
    const map = new Map();
    for (const acc of rawAccounts) {
      const k = acc[keyField];
      let cur = map.get(k);
      if (!cur) {
        cur = { [keyField]: k, totalAccounts: 0, activeCount: 0, warmingCount: 0, frozenCount: 0, abnormalCount: 0 };
        map.set(k, cur);
      }
      cur.totalAccounts += 1;
      if (acc.health === 'active') cur.activeCount += 1;
      else if (acc.health === 'warming') cur.warmingCount += 1;
      else if (acc.health === 'frozen') cur.frozenCount += 1;
      if (acc.isAbnormal) cur.abnormalCount += 1;
    }
    return [...map.values()]
      .map(item => ({ ...item, frozenRate: pctRatio(item.frozenCount, item.totalAccounts) }))
      .sort((a, b) => b.frozenCount - a.frozenCount || b.frozenRate - a.frozenRate);
  };

  return {
    filters: { owner: ownerFilter || 'all', accountType: typeFilter || 'all' },
    totalManaged: rawAccounts.length,
    frozenCount: frozen.length,
    frozenRate: pctRatio(frozen.length, rawAccounts.length),
    abnormalCount: abnormal.length,
    warmingCount: warming.length,
    frozenBreakdown: countReasons(frozen),
    abnormalBreakdown: countReasons(abnormal),
    ownerSummary: buildBucketSummary('owner'),
    typeSummary: buildBucketSummary('accountType'),
    frozenAccounts: frozen,
    abnormalAccounts: abnormal,
  };
}

function resolveMemberWindow({ range = 'this_week', weekStart = '', monthKey = '', now = new Date() }) {
  const safeWeek = String(weekStart || '').trim();
  const safeMonth = String(monthKey || '').trim();
  if (safeWeek) {
    const win = weekBoundsByStart(safeWeek, now);
    return { rangeKey: 'custom_week', win, prevWin: previousWeekWindow(win, now) };
  }
  if (safeMonth) {
    const win = monthBoundsByYm(safeMonth, now);
    return { rangeKey: 'custom_month', win, prevWin: previousMonthWindow(win, now) };
  }
  const safeRange = ['this_week', 'last_week', '30d', 'this_month'].includes(range) ? range : 'this_week';
  const win = resolveOverviewWindow(safeRange, now);
  if (safeRange === 'this_month') {
    return { rangeKey: safeRange, win, prevWin: previousMonthWindow(win, now) };
  }
  if (safeRange === '30d') {
    const prevTo = addDaysYmd(win.from, -1);
    const prevFrom = addDaysYmd(prevTo, -29);
    const prevUntil = win.from;
    const prevWin = {
      kind: 'days',
      key: 'prev_30d',
      from: prevFrom,
      to: prevTo,
      until: prevUntil,
      label: `前 30 天（${prevFrom.slice(5)}~${prevTo.slice(5)}）`,
      fullLabel: `${prevFrom} 至 ${prevTo}`,
      startIso: shanghaiMidnightIso(prevFrom),
      endIso: shanghaiMidnightIso(prevUntil),
      inProgress: false,
    };
    return { rangeKey: safeRange, win, prevWin };
  }
  return { rangeKey: safeRange, win, prevWin: previousWeekWindow(win, now) };
}

function safePostUrl(rawUrl, handle, postId) {
  const s = String(rawUrl || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  return `https://x.com/${encodeURIComponent(String(handle || ''))}/status/${encodeURIComponent(String(postId || ''))}`;
}

// 5. 单个团队成员下钻详情（右侧抽屉：核心指标环比 + 全组排名占比 + 个人日走势 + 赛道拆解 + Top 5 帖 + 账号健康明细）
export function loadTeamMemberDetail(db, {
  selfOwnerName = DEFAULT_SELF,
  owner = '',
  range = 'this_week',
  weekStart = '',
  monthKey = '',
  topPostLimit = 5,
  now = new Date(),
} = {}) {
  const targetOwner = String(owner || '').trim();
  if (!targetOwner) return null;

  const allRawAccounts = loadRawTeamRows(db, { includeInactive: false }).map(r => normalizeTeamAccount(r, selfOwnerName));
  const ownerSet = new Set(allRawAccounts.map(a => a.owner));
  if (!ownerSet.has(targetOwner)) return null;

  const { rangeKey, win, prevWin } = resolveMemberWindow({ range, weekStart, monthKey, now });

  const memberRawAccounts = allRawAccounts.filter(a => a.owner === targetOwner);
  const memberHandleSet = new Set(memberRawAccounts.map(a => a.handle.toLowerCase()));

  // 一次计算全组当期指标，同时收集目标成员专属 dailyTrend，避免重复扫全库帖子与快照
  const teamCur = computeWindowMetrics(db, allRawAccounts, win, now, { dailyFilterHandles: memberHandleSet });
  const teamByOwner = sortByImpressionsDesc(groupRowsBy(teamCur.rows, r => r.owner, 'owner'), 'owner');
  const teamSummary = summarizeGroup(teamCur.rows);

  // 补齐仅晚于当前历史窗口入组的成员，确保成员下拉列表完整
  const availableOwners = [
    ...teamByOwner.map(o => o.owner),
    ...[...ownerSet].filter(o => !teamByOwner.some(x => x.owner === o)).sort((a, b) => a.localeCompare(b, 'zh-CN')),
  ];

  const memberCurRows = teamCur.rows.filter(r => r.owner === targetOwner);
  const memberDailyTrend = teamCur.filteredDailyTrend || [];
  const memberPrev = computeWindowMetrics(db, memberRawAccounts, prevWin, now, { narrowHandles: true });

  const curSummary = summarizeGroup(memberCurRows);
  const prevSummary = summarizeGroup(memberPrev.rows);
  const byAccountType = sortByImpressionsDesc(groupRowsBy(memberCurRows, r => r.accountType, 'accountType'), 'accountType');

  const rankIdx = teamByOwner.findIndex(o => o.owner === targetOwner);
  const rank = rankIdx >= 0 ? rankIdx + 1 : null;
  const impressionsSharePct = (
    curSummary.impressions != null
    && curSummary.impressions >= 0
    && teamSummary.impressions != null
    && teamSummary.impressions > 0
  ) ? pctRatio(curSummary.impressions, teamSummary.impressions) : null;

  const accounts = sortByImpressionsDesc(memberCurRows, 'handle').map(row => {
    const p = memberPrev.byHandle.get(row.handle.toLowerCase());
    return {
      ...row,
      mom: {
        impressions: buildMom(row.impressions, p ? p.impressions : null),
        postsCount: buildMom(row.postsCount, p ? p.postsCount : 0),
        followerGrowth: buildMom(row.followerGrowth, p ? p.followerGrowth : null),
      },
    };
  });

  // 仅查询该成员当期在窗账号的 Top N 最高曝光帖（走 posts_handle_nocase 索引，绝不混入其他成员或对标号）
  const limit = Math.max(1, Math.min(20, Math.round(Number(topPostLimit) || 5)));
  const memberByHandle = new Map(memberCurRows.map(a => [a.handle.toLowerCase(), a]));
  let topPosts = [];
  if (memberByHandle.size > 0) {
    const placeholders = [...memberByHandle.keys()].map(() => '?').join(',');
    const rawPosts = db.prepare(`
      WITH scoped_posts AS (
        SELECT post_id, handle, kind, created_at, text, url
        FROM posts
        WHERE handle COLLATE NOCASE IN (${placeholders})
          AND created_at >= ? AND created_at < ?
          AND kind IN ('original','quote','self_reply')
      ),
      latest AS (
        SELECT ps.post_id, ps.impressions, ps.likes, ps.reposts, ps.replies, ps.quotes, ps.bookmarks,
               ROW_NUMBER() OVER (PARTITION BY ps.post_id ORDER BY ps.fetched_at DESC, ps.id DESC) AS rn
        FROM post_snapshots ps
        INNER JOIN scoped_posts sp ON sp.post_id = ps.post_id
      )
      SELECT sp.post_id, sp.handle, sp.kind, sp.created_at, sp.text, sp.url,
             l.impressions, l.likes, l.reposts, l.replies, l.quotes, l.bookmarks
      FROM scoped_posts sp
      LEFT JOIN latest l ON l.post_id = sp.post_id AND l.rn = 1
      ORDER BY (l.impressions IS NULL) ASC, l.impressions DESC, IFNULL(l.likes, 0) DESC, sp.created_at DESC
      LIMIT ?
    `).all(...memberByHandle.keys(), win.startIso, win.endIso, limit);

    topPosts = rawPosts.map(p => {
      const acc = memberByHandle.get(String(p.handle || '').toLowerCase());
      return {
        postId: p.post_id,
        handle: acc ? acc.handle : p.handle,
        displayName: acc?.displayName || `@${p.handle}`,
        accountType: acc?.accountType || '未分类',
        isPersonal: Boolean(acc?.isPersonal),
        kind: p.kind,
        createdAt: p.created_at,
        text: p.text || '',
        url: safePostUrl(p.url, acc ? acc.handle : p.handle, p.post_id),
        impressions: typeof p.impressions === 'number' && Number.isFinite(p.impressions) ? p.impressions : null,
        likes: typeof p.likes === 'number' && Number.isFinite(p.likes) ? p.likes : null,
        reposts: typeof p.reposts === 'number' && Number.isFinite(p.reposts) ? p.reposts : null,
        replies: typeof p.replies === 'number' && Number.isFinite(p.replies) ? p.replies : null,
        quotes: typeof p.quotes === 'number' && Number.isFinite(p.quotes) ? p.quotes : null,
        bookmarks: typeof p.bookmarks === 'number' && Number.isFinite(p.bookmarks) ? p.bookmarks : null,
      };
    });
  }

  return {
    owner: targetOwner,
    range: rangeKey,
    window: win,
    prevWindow: prevWin,
    rank,
    totalOwners: teamByOwner.length,
    impressionsSharePct,
    availableOwners,
    windowNote: memberCurRows.length === 0 ? '该成员名下账号均晚于当前历史周期才入组，可切换到「本周」或「近 30 天」查看。' : '',
    summary: {
      ...curSummary,
      mom: {
        impressions: buildMom(curSummary.impressions, prevSummary.impressions),
        postsCount: buildMom(curSummary.postsCount, prevSummary.postsCount),
        followerGrowth: buildMom(curSummary.followerGrowth, prevSummary.followerGrowth),
        newAccounts: buildMom(curSummary.newAccounts, prevSummary.newAccounts),
      },
    },
    dailyTrend: memberDailyTrend,
    byAccountType,
    accounts,
    topPosts,
  };
}

// 6. 团队单个账号的公开数据与帖子流水（只呈现公开指标：发帖时间、正文、曝光、赞、转、评、藏；单次索引查询全量聚合无截断误算）
export function loadTeamAccountPosts(db, {
  selfOwnerName = DEFAULT_SELF,
  handle = '',
  range = 'this_week',
  weekStart = '',
  monthKey = '',
  sort = 'time',
  limit = 100,
  now = new Date(),
} = {}) {
  const targetHandle = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!targetHandle) return null;

  // 允许查看团队在管号及暂搁/归档历史号；严格排除 benchmark、已移出 removed 与已解绑个人矩阵号
  const rawRow = db.prepare(`
    SELECT * FROM watchlist
    WHERE handle = ? COLLATE NOCASE
      AND IFNULL(status, '') != 'removed'
      AND (list = 'team' OR (list = 'matrix' AND IFNULL(in_team, 1) = 1))
  `).get(targetHandle);
  if (!rawRow) return null;
  const account = normalizeTeamAccount(rawRow, selfOwnerName);

  const { rangeKey, win } = resolveMemberWindow({ range, weekStart, monthKey, now });
  const { rows } = computeWindowMetrics(db, [account], win, now, { narrowHandles: true });

  // 若该账号入组日期晚于当前历史窗口，保持上下完全同口径（不输出该历史窗口帖子与伪造互动）
  if (!rows.length) {
    return {
      range: rangeKey,
      sort: sort === 'impressions' ? 'impressions' : 'time',
      window: win,
      windowNote: account.addedAt
        ? `该账号于 ${account.addedAt} 入组，晚于当前历史统计周期；可切换「本周」或「近 30 天」查看。`
        : '该账号在当前历史周期无在管记录。',
      account: {
        ...account,
        postsCount: 0,
        impressions: 0,
        interactions: null,
        engagementRate: null,
        followers: null,
        followerGrowth: null,
        likes: null,
        reposts: null,
        replies: null,
        bookmarks: null,
      },
      totalPosts: 0,
      truncated: false,
      posts: [],
    };
  }

  const metrics = rows[0];
  const safeSort = sort === 'impressions' ? 'impressions' : 'time';
  const safeLimit = Math.max(1, Math.min(200, Math.round(Number(limit) || 100)));

  // 单次走 posts_handle_nocase 索引拉取该号全窗口帖子与最新快照，同时完成全量互动汇总与排序截取
  const allPosts = db.prepare(`
    WITH scoped_posts AS (
      SELECT post_id, handle, kind, created_at, text, url
      FROM posts
      WHERE handle COLLATE NOCASE = ?
        AND created_at >= ? AND created_at < ?
        AND kind IN ('original','quote','self_reply')
    ),
    latest AS (
      SELECT ps.post_id, ps.impressions, ps.likes, ps.reposts, ps.replies, ps.quotes, ps.bookmarks,
             ROW_NUMBER() OVER (PARTITION BY ps.post_id ORDER BY ps.fetched_at DESC, ps.id DESC) AS rn
      FROM post_snapshots ps
      INNER JOIN scoped_posts sp ON sp.post_id = ps.post_id
    )
    SELECT sp.post_id, sp.handle, sp.kind, sp.created_at, sp.text, sp.url,
           l.impressions, l.likes, l.reposts, l.replies, l.quotes, l.bookmarks
    FROM scoped_posts sp
    LEFT JOIN latest l ON l.post_id = sp.post_id AND l.rn = 1
  `).all(targetHandle, win.startIso, win.endIso);

  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  let likes = null;
  let reposts = null;
  let replies = null;
  let bookmarks = null;
  for (const p of allPosts) {
    likes = addNullable(likes, numOrNull(p.likes));
    reposts = addNullable(reposts, numOrNull(p.reposts));
    replies = addNullable(replies, numOrNull(p.replies));
    bookmarks = addNullable(bookmarks, numOrNull(p.bookmarks));
  }

  allPosts.sort((a, b) => {
    if (safeSort === 'impressions') {
      const aNull = numOrNull(a.impressions) == null ? 1 : 0;
      const bNull = numOrNull(b.impressions) == null ? 1 : 0;
      if (aNull !== bNull) return aNull - bNull;
      if ((b.impressions ?? 0) !== (a.impressions ?? 0)) return (b.impressions ?? 0) - (a.impressions ?? 0);
    }
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    return a.post_id < b.post_id ? 1 : (a.post_id > b.post_id ? -1 : 0);
  });

  const posts = allPosts.slice(0, safeLimit).map(p => ({
    postId: p.post_id,
    handle: account.handle,
    kind: p.kind,
    createdAt: p.created_at,
    text: p.text || '',
    url: safePostUrl(p.url, account.handle, p.post_id),
    impressions: numOrNull(p.impressions),
    likes: numOrNull(p.likes),
    reposts: numOrNull(p.reposts),
    replies: numOrNull(p.replies),
    quotes: numOrNull(p.quotes),
    bookmarks: numOrNull(p.bookmarks),
  }));

  const inactiveNote = account.health === 'inactive'
    ? `该账号当前为「${account.healthLabel}」状态，以下为只读历史公开记录（不计入在管主盘）。`
    : '';

  return {
    range: rangeKey,
    sort: safeSort,
    window: win,
    windowNote: inactiveNote,
    account: {
      ...metrics,
      likes,
      reposts,
      replies,
      bookmarks,
    },
    totalPosts: metrics.postsCount,
    truncated: metrics.postsCount > posts.length,
    posts,
  };
}
