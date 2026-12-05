// 矩阵页读 L1：单次批量 SQL（无 N+1），支持当天 / 近 7 天 / 近 30 天视图、汇总、趋势、时段热力与异常打标。
import { bookmarkPermille, buildHourlyHeatmap, buildTimeSlots, deepEngagementShare, detectAnomalies, detectLang, postSignals, rollingBaseline } from './insights.mjs';
import { shanghaiDate } from './dates.mjs';
import { growthOverDays, matrixRows } from './matrix-view.mjs';
import { median, viralFlags } from './viral.mjs';

const KEPT = ['original', 'quote', 'self_reply'];

const RANGES = {
  '1d': { range: '1d', label: '今天', prevLabel: '昨日', days: 1 },
  '7d': { range: '7d', label: '近 7 天', prevLabel: '上 7 天', days: 7 },
  '14d': { range: '14d', label: '近 14 天', prevLabel: '上 14 天', days: 14 },
  '30d': { range: '30d', label: '近 30 天', prevLabel: '上 30 天', days: 30 },
};

function pctChange(cur, prev) {
  if (cur == null || prev == null || prev <= 0) return null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

function buildMom(curPosts, curImp, curRate, prevPosts, prevImp, prevRate, prevLabel) {
  const hasPrev = (prevPosts || 0) > 0 || (prevImp || 0) > 0;
  return {
    prevLabel,
    hasPrev,
    prevPosts: prevPosts || 0,
    prevImpressions: prevImp || 0,
    prevEngagementRate: prevRate,
    postsDelta: curPosts != null ? curPosts - (prevPosts || 0) : null,
    postsPct: pctChange(curPosts, prevPosts),
    impressionsDelta: curImp != null ? curImp - (prevImp || 0) : null,
    impressionsPct: pctChange(curImp, prevImp),
    engagementDelta: curRate != null && prevRate != null ? Math.round((curRate - prevRate) * 10) / 10 : null,
  };
}

const SHANGHAI_DAY_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });
const SHANGHAI_HOUR_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' });

function addNullable(sum, value) {
  if (value == null) return sum;
  return (sum || 0) + value;
}

function emptyMetrics() {
  return { impressions: null, likes: null, reposts: null, replies: null, quotes: null, bookmarks: null };
}

function accumulateMetrics(acc, item) {
  acc.impressions = addNullable(acc.impressions, item.impressions);
  acc.likes = addNullable(acc.likes, item.likes);
  acc.reposts = addNullable(acc.reposts, item.reposts);
  acc.replies = addNullable(acc.replies, item.replies);
  acc.quotes = addNullable(acc.quotes, item.quotes);
  acc.bookmarks = addNullable(acc.bookmarks, item.bookmarks);
}

function rate(impressions, parts) {
  if (impressions == null || impressions <= 0) return null;
  if (parts.every(value => value == null)) return null;
  const interactions = parts.reduce((sum, value) => sum + (value || 0), 0);
  return Math.round(interactions / impressions * 1000) / 10;
}

function shanghaiDay(iso) {
  const parts = SHANGHAI_DAY_FMT.formatToParts(new Date(iso));
  const pick = (type) => Number(parts.find(item => item.type === type).value);
  return `${pick('month')}/${pick('day')}`;
}

function shanghaiHour(iso) {
  const parts = SHANGHAI_HOUR_FMT.formatToParts(new Date(iso));
  return Number(parts.find(item => item.type === 'hour').value);
}

function gapText(account) {
  if (account.status === 'dead') {
    const when = account.status_since ? shanghaiDay(account.status_since) : '';
    return `${account.status_detail || '已停用'}${when ? ` · ${when}` : ''}`;
  }
  if (account.status === 'suspended') return '已封禁';
  if (account.status === 'not_found') return '查无此号';
  if (account.status === 'protected') return '仅粉丝';
  if (account.status === 'invalid_handle') return '格式不对';
  if (account.status === 'posts_error') return '帖子未更新';
  if (account.status === 'warming') return '养号中';
  if (account.backfill_until_id) return '本次未取全';
  return '';
}

export function rangeSinceIso(rangeKey, now) {
  if (rangeKey === '1d') {
    const today = shanghaiDate(now);
    return new Date(`${today}T00:00:00+08:00`).toISOString();
  }
  const meta = RANGES[rangeKey] || RANGES['7d'];
  return new Date(now.getTime() - meta.days * 864e5).toISOString();
}

export function prevRangeWindow(rangeKey, now) {
  const until = rangeSinceIso(rangeKey, now);
  const meta = RANGES[rangeKey] || RANGES['7d'];
  const since = new Date(Date.parse(until) - meta.days * 864e5).toISOString();
  return { since, until };
}

function pushTrendAccount(bucket, post) {
  let map = bucket._accMap;
  if (!map) {
    map = new Map();
    bucket._accMap = map;
  }
  const key = post.handle;
  const cur = map.get(key) || { handle: key, displayName: post.displayName || `@${key}`, posts: 0, impressions: 0 };
  cur.posts += 1;
  if (post.impressions != null) cur.impressions += post.impressions;
  map.set(key, cur);
}

function finalizeTrendBuckets(buckets) {
  return buckets.map(({ _accMap, ...rest }) => ({
    ...rest,
    accounts: _accMap
      ? [..._accMap.values()].sort((a, b) => (b.impressions - a.impressions) || (b.posts - a.posts))
      : [],
  }));
}

function buildTrend(rangeKey, posts, now) {
  if (rangeKey === '1d') {
    const buckets = Array.from({ length: 24 }, (_, hour) => ({
      key: String(hour).padStart(2, '0'),
      label: `${String(hour).padStart(2, '0')}:00`,
      posts: 0,
      impressions: 0,
    }));
    for (const post of posts) {
      if (!post.createdAt) continue;
      const hour = shanghaiHour(post.createdAt);
      if (hour < 0 || hour > 23) continue;
      buckets[hour].posts += 1;
      if (post.impressions != null) buckets[hour].impressions += post.impressions;
      pushTrendAccount(buckets[hour], post);
    }
    return finalizeTrendBuckets(buckets);
  }
  const days = (RANGES[rangeKey] || RANGES['7d']).days;
  const today = shanghaiDate(now);
  const anchor = Date.parse(`${today}T12:00:00+08:00`);
  const buckets = [];
  const byDay = new Map();
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(anchor - offset * 864e5);
    const key = shanghaiDate(date);
    const item = { key, label: shanghaiDay(date.toISOString()), posts: 0, impressions: 0 };
    buckets.push(item);
    byDay.set(key, item);
  }
  for (const post of posts) {
    if (!post.createdAt) continue;
    const key = shanghaiDate(post.createdAt);
    const hit = byDay.get(key);
    if (!hit) continue;
    hit.posts += 1;
    if (post.impressions != null) hit.impressions += post.impressions;
    pushTrendAccount(hit, post);
  }
  return finalizeTrendBuckets(buckets);
}

// 单次窗口函数查询：消除原 324+ 次 N+1 SQL 循环（默认严格排除 list='team'，防止团队号污染个人视图）
export function loadPosts(db, now = new Date(), { days = 30, includeTeam = false } = {}) {
  const since = new Date(now.getTime() - days * 864e5).toISOString();
  const teamClause = includeTeam ? '' : `AND (w.list IS NULL OR w.list IN ('matrix','benchmark'))`;
  const rows = db.prepare(`
    WITH win_posts AS (
      SELECT p.post_id, p.handle, p.kind, p.created_at, p.text, p.url, w.display_name, w.list
      FROM posts p
      LEFT JOIN watchlist w ON w.handle = p.handle
      WHERE p.created_at >= ? AND p.kind IN ('original','quote','self_reply') ${teamClause}
    ),
    latest AS (
      SELECT ps.post_id, ps.source, ps.fetched_at, ps.impressions, ps.likes, ps.reposts, ps.replies, ps.quotes, ps.bookmarks,
             ROW_NUMBER() OVER (PARTITION BY ps.post_id ORDER BY ps.fetched_at DESC, ps.id DESC) AS rn
      FROM post_snapshots ps
      INNER JOIN win_posts wp ON wp.post_id = ps.post_id
    )
    SELECT wp.post_id, wp.handle, wp.kind, wp.created_at, wp.text, wp.url,
           wp.display_name, wp.list,
           l.source, l.fetched_at, l.impressions, l.likes, l.reposts, l.replies, l.quotes, l.bookmarks
    FROM win_posts wp
    LEFT JOIN latest l ON l.post_id = wp.post_id AND l.rn = 1
    ORDER BY wp.created_at DESC
  `).all(since);

  const byHandle = new Map();
  for (const row of rows) {
    const list = byHandle.get(row.handle) || [];
    list.push(row);
    byHandle.set(row.handle, list);
  }
  return rows.map(row => {
    const others = (byHandle.get(row.handle) || [])
      .filter(item => item.post_id !== row.post_id && item.impressions != null)
      .map(item => item.impressions);
    const impressions = row.impressions ?? null;
    const likes = row.likes ?? null;
    const reposts = row.reposts ?? null;
    const replies = row.replies ?? null;
    const quotes = row.quotes ?? null;
    const bookmarks = row.bookmarks ?? null;
    const signals = postSignals(row.text || '');
    return {
      postId: row.post_id,
      handle: row.handle,
      displayName: row.display_name || '',
      list: row.list || 'matrix',
      kind: row.kind,
      createdAt: row.created_at,
      text: row.text || '',
      url: row.url || '',
      impressions,
      likes,
      reposts,
      replies,
      quotes,
      bookmarks,
      engagementRate: rate(impressions, [likes, reposts, replies, quotes, bookmarks]),
      deepShare: deepEngagementShare({ likes, reposts, replies, quotes, bookmarks }),
      bookmarkPermille: bookmarkPermille(impressions, bookmarks),
      lang: detectLang(row.text || ''),
      hasHashtag: signals.hasHashtag,
      hasExternalLink: signals.hasExternalLink,
      source: row.source || '',
      dataTime: row.fetched_at || null,
      viral: viralFlags(impressions, others),
    };
  });
}

function loadContext(db, now, existingPosts = null) {
  const accounts = db.prepare(`SELECT * FROM watchlist WHERE enabled=1 AND list IN ('matrix','benchmark')`).all();
  const snapsByHandle = new Map();
  // 单次批量读取全部账号快照，消除按账号循环 N+1 查询
  const allSnaps = db.prepare('SELECT handle, fetched_at, followers, source FROM account_snapshots ORDER BY fetched_at').all();
  for (const snap of allSnaps) {
    const list = snapsByHandle.get(snap.handle) || [];
    list.push(snap);
    snapsByHandle.set(snap.handle, list);
  }
  const allPosts = existingPosts || loadPosts(db, now, { days: 60 });
  const since30 = rangeSinceIso('30d', now);
  const postsByHandle30d = new Map();
  for (const post of allPosts) {
    if (!post.createdAt || post.createdAt < since30) continue;
    const list = postsByHandle30d.get(post.handle) || [];
    list.push(post);
    postsByHandle30d.set(post.handle, list);
  }
  // 预先统计同期大盘活跃健康样本，供异常归因 4 维排除法对比「单号问题 vs 大盘波动」
  const since7 = rangeSinceIso('7d', now);
  const views7ByHandle = new Map();
  for (const post of allPosts) {
    if (!post.createdAt || post.createdAt < since7 || post.impressions == null) continue;
    const arr = views7ByHandle.get(post.handle) || [];
    arr.push(post.impressions);
    views7ByHandle.set(post.handle, arr);
  }
  const healthyMedians = [];
  let activeHealthy = 0;
  let totalActive = 0;
  for (const account of accounts) {
    const arr = views7ByHandle.get(account.handle) || [];
    if (!arr.length) continue;
    totalActive += 1;
    const med = median(arr);
    if (account.search_visible !== 0 && (med ?? 0) >= 500) {
      activeHealthy += 1;
      healthyMedians.push(med);
    }
  }
  const peerMedian7d = healthyMedians.length ? median(healthyMedians) : null;

  const anomaliesByHandle = new Map();
  for (const account of accounts) {
    const selfHealthy = account.search_visible !== 0 && ((median(views7ByHandle.get(account.handle) || []) ?? 0) >= 500) ? 1 : 0;
    const peerContext = {
      totalActive: Math.max(0, totalActive - (views7ByHandle.has(account.handle) ? 1 : 0)),
      activeHealthy: Math.max(0, activeHealthy - selfHealthy),
      peerMedian7d,
    };
    const snaps = snapsByHandle.get(account.handle) || [];
    const latestSnap = snaps.length ? snaps[snaps.length - 1] : null;
    const acctWithFans = { ...account, followers: latestSnap?.followers ?? null };
    anomaliesByHandle.set(account.handle, detectAnomalies(acctWithFans, postsByHandle30d.get(account.handle) || [], now, peerContext));
  }
  return { accounts, snapsByHandle, allPosts, anomaliesByHandle };
}

function buildView(ctx, rangeKey, now, { includeSeries = true, includeTime = true } = {}) {
  const { accounts, snapsByHandle, allPosts, anomaliesByHandle } = ctx;
  const meta = RANGES[rangeKey] || RANGES['7d'];
  const since = rangeSinceIso(meta.range, now);
  const prevWin = prevRangeWindow(meta.range, now);
  const enabledSet = new Set(accounts.map(account => account.handle));
  const listByHandle = new Map(accounts.map(account => [account.handle, account.list || 'matrix']));
  const inWindowPosts = allPosts.filter(post => enabledSet.has(post.handle) && post.createdAt && post.createdAt >= since);
  const prevWindowPosts = allPosts.filter(post => enabledSet.has(post.handle) && post.createdAt && post.createdAt >= prevWin.since && post.createdAt < prevWin.until);

  const byHandle = new Map();
  for (const post of inWindowPosts) {
    const list = byHandle.get(post.handle) || [];
    list.push(post);
    byHandle.set(post.handle, list);
  }
  const prevByHandle = new Map();
  for (const post of prevWindowPosts) {
    const list = prevByHandle.get(post.handle) || [];
    list.push(post);
    prevByHandle.set(post.handle, list);
  }

  const built = accounts.map(account => {
    const snaps = snapsByHandle.get(account.handle) || [];
    const posts = byHandle.get(account.handle) || [];
    const prevPosts = prevByHandle.get(account.handle) || [];
    const m = emptyMetrics();
    const pm = emptyMetrics();
    let viralAbsolute = 0;
    let viralRelative = 0;
    let hashtagCount = 0;
    let zhCount = 0;
    let enCount = 0;
    for (const post of posts) {
      accumulateMetrics(m, post);
      if (post.viral?.absolute) viralAbsolute += 1;
      if (post.viral?.relative) viralRelative += 1;
      if (post.hasHashtag) hashtagCount += 1;
      if (post.lang === 'zh') zhCount += 1;
      else if (post.lang === 'en') enCount += 1;
    }
    for (const post of prevPosts) {
      accumulateMetrics(pm, post);
    }
    const latest = snaps.at(-1);
    const dataTime = latest?.fetched_at || null;
    const age = dataTime ? now.getTime() - Date.parse(dataTime) : Infinity;
    const limit = account.list === 'benchmark' ? 36 : 18;
    const samples = snaps.map(snap => ({ at: snap.fetched_at, followers: snap.followers }));
    const lang = posts.length ? (zhCount >= enCount && zhCount > 0 ? 'zh' : (enCount > 0 ? 'en' : 'other')) : null;
    const curRate = rate(m.impressions, [m.likes, m.reposts, m.replies, m.quotes, m.bookmarks]);
    const prevRate = rate(pm.impressions, [pm.likes, pm.reposts, pm.replies, pm.quotes, pm.bookmarks]);
    return {
      handle: account.handle,
      display_name: account.display_name,
      avatar_url: account.avatar_url || '',
      group: account.group,
      note: account.note,
      list: account.list,
      followers: latest ? latest.followers : null,
      samples,
      posts7: latest ? posts.length : null,
      impressions7: m.impressions,
      engagementRate: curRate,
      source: latest?.source || '',
      dataTime,
      gap: gapText(account),
      stale: Boolean(dataTime) && age > limit * 3600e3,
      status: account.status,
      _rangeGrowth: growthOverDays(samples, meta.days, now),
      _metrics: m,
      _prevMetrics: pm,
      _prevPosts: prevPosts.length,
      _mom: buildMom(latest ? posts.length : null, m.impressions, curRate, prevPosts.length, pm.impressions, prevRate, meta.prevLabel),
      _deepShare: deepEngagementShare(m),
      _bookmarkPermille: bookmarkPermille(m.impressions, m.bookmarks),
      _hashtagCount: hashtagCount,
      _hashtagRate: posts.length ? Math.round((hashtagCount / posts.length) * 100) : null,
      _lang: lang,
      _viralAbsolute: viralAbsolute,
      _viralRelative: viralRelative,
      _searchVisible: account.search_visible ?? null,
    };
  });

  const extraByHandle = new Map(built.map(item => [item.handle, item]));
  const rows = matrixRows(built, now).map(row => {
    const extra = extraByHandle.get(row.handle);
    const m = extra?._metrics || emptyMetrics();
    const out = {
      ...row,
      avatarUrl: extra?.avatar_url || '',
      list: extra?.list || 'matrix',
      status: extra?.status || '',
      growth: extra?._rangeGrowth ?? null,
      posts: row.posts7,
      impressions: row.impressions7,
      mom: extra?._mom || null,
      likes: m.likes,
      reposts: m.reposts,
      replies: m.replies,
      quotes: m.quotes,
      bookmarks: m.bookmarks,
      deepShare: extra?._deepShare ?? null,
      bookmarkPermille: extra?._bookmarkPermille ?? null,
      hashtagCount: extra?._hashtagCount ?? 0,
      hashtagRate: extra?._hashtagRate ?? null,
      lang: extra?._lang ?? null,
      searchVisible: extra?._searchVisible ?? null,
      anomalies: anomaliesByHandle.get(row.handle) || [],
      viralAbsolute: extra?._viralAbsolute || 0,
      viralRelative: extra?._viralRelative || 0,
    };
    if (!includeSeries) delete out.series;
    return out;
  });

  const summarizeRows = (targetRows) => {
    let totalFollowers = null;
    let totalGrowth = null;
    let totalPosts = null;
    let totalPrevPosts = 0;
    const totalM = emptyMetrics();
    const totalPrevM = emptyMetrics();
    let totalViralAbsolute = 0;
    let totalViralRelative = 0;
    let anomalyCount = 0;
    const groupMap = new Map();

    for (const row of targetRows) {
      const extra = extraByHandle.get(row.handle);
      const m = extra?._metrics || emptyMetrics();
      const pm = extra?._prevMetrics || emptyMetrics();
      totalFollowers = addNullable(totalFollowers, row.followers);
      totalGrowth = addNullable(totalGrowth, row.growth);
      totalPosts = addNullable(totalPosts, row.posts);
      totalPrevPosts += extra?._prevPosts || 0;
      accumulateMetrics(totalM, m);
      accumulateMetrics(totalPrevM, pm);
      totalViralAbsolute += row.viralAbsolute || 0;
      totalViralRelative += row.viralRelative || 0;
      if (row.anomalies.length) anomalyCount += 1;

      const groupKey = row.group || '未分组';
      const grp = groupMap.get(groupKey) || { group: groupKey, accounts: 0, followers: null, posts: null, m: emptyMetrics() };
      grp.accounts += 1;
      grp.followers = addNullable(grp.followers, row.followers);
      grp.posts = addNullable(grp.posts, row.posts);
      accumulateMetrics(grp.m, m);
      groupMap.set(groupKey, grp);
    }

    const groups = [...groupMap.values()].map(grp => ({
      group: grp.group,
      accounts: grp.accounts,
      followers: grp.followers,
      posts: grp.posts,
      impressions: grp.m.impressions,
      engagementRate: rate(grp.m.impressions, [grp.m.likes, grp.m.reposts, grp.m.replies, grp.m.quotes, grp.m.bookmarks]),
      deepShare: deepEngagementShare(grp.m),
    })).sort((a, b) => (b.impressions || 0) - (a.impressions || 0));

    const curRate = rate(totalM.impressions, [totalM.likes, totalM.reposts, totalM.replies, totalM.quotes, totalM.bookmarks]);
    const prevRate = rate(totalPrevM.impressions, [totalPrevM.likes, totalPrevM.reposts, totalPrevM.replies, totalPrevM.quotes, totalPrevM.bookmarks]);
    return {
      accounts: targetRows.length,
      followers: totalFollowers,
      growth: totalGrowth,
      posts: totalPosts,
      impressions: totalM.impressions,
      engagementRate: curRate,
      deepShare: deepEngagementShare(totalM),
      bookmarkPermille: bookmarkPermille(totalM.impressions, totalM.bookmarks),
      viralAbsolute: totalViralAbsolute,
      viralRelative: totalViralRelative,
      anomalyCount,
      mom: buildMom(totalPosts, totalM.impressions, curRate, totalPrevPosts, totalPrevM.impressions, prevRate, meta.prevLabel),
      groups,
    };
  };

  const matrixOnlyRows = rows.filter(r => r.list === 'matrix');
  const benchmarkOnlyRows = rows.filter(r => r.list === 'benchmark');
  const matrixPosts = inWindowPosts.filter(p => listByHandle.get(p.handle) === 'matrix');
  const benchmarkPosts = inWindowPosts.filter(p => listByHandle.get(p.handle) === 'benchmark');

  let timeAnalysis = null;
  let timeSlots = null;
  if (includeTime) {
    const packTime = (list) => ({
      all: { slots6: buildTimeSlots(list), hours24: buildHourlyHeatmap(list) },
      zh: { slots6: buildTimeSlots(list.filter(p => p.lang === 'zh')), hours24: buildHourlyHeatmap(list.filter(p => p.lang === 'zh')) },
      en: { slots6: buildTimeSlots(list.filter(p => p.lang === 'en')), hours24: buildHourlyHeatmap(list.filter(p => p.lang === 'en')) },
    });
    timeAnalysis = {
      all: packTime(inWindowPosts),
      matrix: packTime(matrixPosts),
      benchmark: packTime(benchmarkPosts),
    };
    // 复用同一份 slots6 引用，不重复计算
    timeSlots = {
      all: timeAnalysis.all.all.slots6,
      matrix: timeAnalysis.matrix.all.slots6,
      benchmark: timeAnalysis.benchmark.all.slots6,
    };
  }

  return {
    range: meta.range,
    label: meta.label,
    rows,
    summary: summarizeRows(matrixOnlyRows),
    benchmarkSummary: summarizeRows(benchmarkOnlyRows),
    trend: buildTrend(meta.range, matrixPosts, now),
    timeSlots,
    timeAnalysis,
  };
}

export function loadAccountAnalytics(db, now = new Date(), posts = null) {
  const allPosts = posts || loadPosts(db, now, { days: 30 });
  const byHandle = new Map();
  for (const post of allPosts) {
    const list = byHandle.get(post.handle) || [];
    list.push(post);
    byHandle.set(post.handle, list);
  }
  const out = {};
  for (const [handle, list] of byHandle) {
    const baselines = {};
    for (const item of rollingBaseline(list, 10)) baselines[item.postId] = item.baseline;
    out[handle] = {
      timeSlots: buildTimeSlots(list),
      hours24: buildHourlyHeatmap(list),
      baselines,
    };
  }
  return out;
}

export function loadAccountCurves(db, now = new Date(), posts = null) {
  const allPosts = posts || loadPosts(db, now, { days: 30 });
  const matrixAccounts = db.prepare(`SELECT handle FROM watchlist WHERE enabled=1 AND list='matrix' AND IFNULL(status,'')!='removed'`).all();
  const today = shanghaiDate(now);
  const anchor = Date.parse(`${today}T12:00:00+08:00`);
  const days = [];
  for (let offset = 29; offset >= 0; offset -= 1) {
    days.push(shanghaiDate(new Date(anchor - offset * 864e5)));
  }
  const byHandleDay = new Map();
  for (const post of allPosts) {
    if (post.list !== 'matrix' || !post.createdAt) continue;
    const day = shanghaiDate(post.createdAt);
    if (!day) continue;
    const key = `${post.handle}\0${day}`;
    const cur = byHandleDay.get(key) || { imp: 0, posts: 0 };
    cur.posts += 1;
    if (post.impressions != null) cur.imp += post.impressions;
    byHandleDay.set(key, cur);
  }
  const curves = {};
  for (const { handle } of matrixAccounts) {
    let cum = 0;
    const pts = [];
    for (const day of days) {
      const hit = byHandleDay.get(`${handle}\0${day}`);
      if (hit) cum += hit.imp;
      pts.push({ d: day.slice(5), imp: hit?.imp || 0, cum, p: hit?.posts || 0 });
    }
    curves[handle] = pts;
  }
  return curves;
}

export function loadPausedAccounts(db, now = new Date(), posts = null) {
  const paused = db.prepare(`SELECT handle, list, "group" AS group_name, display_name, note, status, status_detail, updated_at FROM watchlist WHERE list IN ('matrix','benchmark') AND status IN ('paused', 'archived') ORDER BY updated_at DESC`).all();
  if (!paused.length) return [];
  const allPosts = posts || loadPosts(db, now, { days: 30 });
  const statsByHandle = new Map();
  for (const post of allPosts) {
    const cur = statsByHandle.get(post.handle) || { posts30: 0, impressions30: 0 };
    cur.posts30 += 1;
    if (post.impressions != null) cur.impressions30 += post.impressions;
    statsByHandle.set(post.handle, cur);
  }
  const latestSnap = new Map();
  for (const snap of db.prepare('SELECT handle, followers, fetched_at FROM account_snapshots ORDER BY fetched_at').all()) {
    latestSnap.set(snap.handle, snap);
  }
  return paused.map(acc => {
    const st = statsByHandle.get(acc.handle) || { posts30: 0, impressions30: 0 };
    const snap = latestSnap.get(acc.handle);
    return {
      handle: acc.handle,
      displayName: acc.display_name || `@${acc.handle}`,
      list: acc.list || 'matrix',
      group: acc.group_name || '',
      note: acc.note || '',
      status: acc.status,
      reason: acc.status_detail || (acc.status === 'archived' ? '已归档，保留历史数据' : '已暂搁，保留历史数据'),
      followers: snap?.followers ?? null,
      posts30: st.posts30,
      impressions30: st.impressions30,
      pausedAt: acc.updated_at || '',
    };
  });
}

export function loadMatrixView(db, now = new Date(), range = '7d', posts = null, opts = {}) {
  const ctx = loadContext(db, now, posts);
  return buildView(ctx, range, now, opts);
}

export function loadMatrixBundle(db, now = new Date(), posts = null) {
  const ctx = loadContext(db, now, posts);
  return {
    '1d': buildView(ctx, '1d', now, { includeSeries: false, includeTime: false }),
    '7d': buildView(ctx, '7d', now, { includeSeries: true, includeTime: true }),
    '14d': buildView(ctx, '14d', now, { includeSeries: false, includeTime: true }),
    '30d': buildView(ctx, '30d', now, { includeSeries: false, includeTime: true }),
  };
}

export function loadMatrix(db, now = new Date(), { range = '7d' } = {}) {
  return loadMatrixView(db, now, range, null, { includeSeries: true, includeTime: false }).rows;
}

export { KEPT };
