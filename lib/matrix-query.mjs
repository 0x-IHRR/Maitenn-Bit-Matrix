// 矩阵页读 L1：支持当天 / 近 7 天 / 近 30 天视图、全盘汇总、趋势、时段热力矩阵、深互动与异常打标。
import { bookmarkPermille, buildHourlyHeatmap, buildTimeSlots, deepEngagementShare, detectAnomalies, detectLang, postSignals, rollingBaseline } from './insights.mjs';
import { shanghaiDate } from './dates.mjs';
import { growthOverDays, matrixRows } from './matrix-view.mjs';
import { viralFlags } from './viral.mjs';

const KEPT = ['original', 'quote', 'self_reply'];

const RANGES = {
  '1d': { range: '1d', label: '当天', days: 1 },
  '7d': { range: '7d', label: '近 7 天', days: 7 },
  '30d': { range: '30d', label: '近 30 天', days: 30 },
};

function addNullable(sum, value) {
  if (value == null) return sum;
  return (sum || 0) + value;
}

function rate(impressions, parts) {
  if (impressions == null || impressions <= 0) return null;
  if (parts.every(value => value == null)) return null;
  const interactions = parts.reduce((sum, value) => sum + (value || 0), 0);
  return Math.round(interactions / impressions * 1000) / 10;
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
  if (account.backfill_until_id) return '本次未取全';
  return '';
}

function shanghaiDay(iso) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).formatToParts(new Date(iso));
  const pick = (type) => Number(parts.find(item => item.type === type).value);
  return `${pick('month')}/${pick('day')}`;
}

function shanghaiHour(iso) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  return Number(parts.find(item => item.type === 'hour').value);
}

function rangeSinceIso(rangeKey, now) {
  if (rangeKey === '1d') {
    const today = shanghaiDate(now);
    return new Date(`${today}T00:00:00+08:00`).toISOString();
  }
  const meta = RANGES[rangeKey] || RANGES['7d'];
  return new Date(now.getTime() - meta.days * 864e5).toISOString();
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
    }
    return buckets;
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
  }
  return buckets;
}

export function loadPosts(db, now = new Date(), { days = 30 } = {}) {
  const since = new Date(now.getTime() - days * 864e5).toISOString();
  const watchMap = new Map(
    db.prepare('SELECT handle, display_name, list FROM watchlist').all().map(row => [row.handle, row]),
  );
  const posts = db.prepare(`SELECT post_id, handle, kind, created_at, text, url FROM posts WHERE kind IN ('original','quote','self_reply') AND created_at>=? ORDER BY created_at DESC`).all(since);
  const snaps = new Map();
  for (const post of posts) snaps.set(post.post_id, db.prepare('SELECT * FROM post_snapshots WHERE post_id=? ORDER BY fetched_at DESC LIMIT 1').get(post.post_id) || null);
  const byHandle = new Map();
  for (const post of posts) {
    const list = byHandle.get(post.handle) || [];
    list.push(post);
    byHandle.set(post.handle, list);
  }
  return posts.map(post => {
    const snap = snaps.get(post.post_id);
    const others = (byHandle.get(post.handle) || []).filter(item => item.post_id !== post.post_id).map(item => snaps.get(item.post_id)?.impressions).filter(value => value != null);
    const impressions = snap ? snap.impressions : null;
    const likes = snap ? snap.likes : null;
    const reposts = snap ? snap.reposts : null;
    const replies = snap ? snap.replies : null;
    const quotes = snap ? snap.quotes : null;
    const bookmarks = snap ? snap.bookmarks : null;
    const info = watchMap.get(post.handle);
    const signals = postSignals(post.text || '');
    return {
      postId: post.post_id,
      handle: post.handle,
      displayName: info?.display_name || '',
      list: info?.list || 'matrix',
      kind: post.kind,
      createdAt: post.created_at,
      text: post.text || '',
      url: post.url || '',
      impressions,
      likes,
      reposts,
      replies,
      quotes,
      bookmarks,
      engagementRate: rate(impressions, [likes, reposts, replies, quotes, bookmarks]),
      deepShare: deepEngagementShare({ likes, reposts, replies, quotes, bookmarks }),
      bookmarkPermille: bookmarkPermille(impressions, bookmarks),
      lang: detectLang(post.text || ''),
      hasHashtag: signals.hasHashtag,
      hasExternalLink: signals.hasExternalLink,
      source: snap?.source || '',
      dataTime: snap?.fetched_at || null,
      viral: viralFlags(impressions, others),
    };
  });
}

function buildView(accounts, snapsByHandle, allPosts, anomaliesByHandle, rangeKey, now) {
  const meta = RANGES[rangeKey] || RANGES['7d'];
  const since = rangeSinceIso(meta.range, now);
  const enabledSet = new Set(accounts.map(account => account.handle));
  const listByHandle = new Map(accounts.map(account => [account.handle, account.list || 'matrix']));
  const inWindowPosts = allPosts.filter(post => enabledSet.has(post.handle) && post.createdAt && post.createdAt >= since);

  const byHandle = new Map();
  for (const post of inWindowPosts) {
    const list = byHandle.get(post.handle) || [];
    list.push(post);
    byHandle.set(post.handle, list);
  }

  const built = accounts.map(account => {
    const snaps = snapsByHandle.get(account.handle) || [];
    const posts = byHandle.get(account.handle) || [];
    let impressions = null;
    let likes = null;
    let reposts = null;
    let replies = null;
    let quotes = null;
    let bookmarks = null;
    let viralAbsolute = 0;
    let viralRelative = 0;
    let hashtagCount = 0;
    let zhCount = 0;
    let enCount = 0;
    for (const post of posts) {
      impressions = addNullable(impressions, post.impressions);
      likes = addNullable(likes, post.likes);
      reposts = addNullable(reposts, post.reposts);
      replies = addNullable(replies, post.replies);
      quotes = addNullable(quotes, post.quotes);
      bookmarks = addNullable(bookmarks, post.bookmarks);
      if (post.viral?.absolute) viralAbsolute += 1;
      if (post.viral?.relative) viralRelative += 1;
      if (post.hasHashtag) hashtagCount += 1;
      if (post.lang === 'zh') zhCount += 1;
      else if (post.lang === 'en') enCount += 1;
    }
    const latest = snaps.at(-1);
    const dataTime = latest?.fetched_at || null;
    const age = dataTime ? now.getTime() - Date.parse(dataTime) : Infinity;
    const limit = account.list === 'benchmark' ? 36 : 18;
    const samples = snaps.map(snap => ({ at: snap.fetched_at, followers: snap.followers }));
    const lang = posts.length ? (zhCount >= enCount && zhCount > 0 ? 'zh' : (enCount > 0 ? 'en' : 'other')) : null;
    return {
      handle: account.handle,
      display_name: account.display_name,
      group: account.group,
      note: account.note,
      list: account.list,
      followers: latest ? latest.followers : null,
      samples,
      posts7: latest ? posts.length : null,
      impressions7: impressions,
      engagementRate: rate(impressions, [likes, reposts, replies, quotes, bookmarks]),
      source: latest?.source || '',
      dataTime,
      gap: gapText(account),
      stale: Boolean(dataTime) && age > limit * 3600e3,
      status: account.status,
      _rangeGrowth: growthOverDays(samples, meta.days, now),
      _likes: likes,
      _reposts: reposts,
      _replies: replies,
      _quotes: quotes,
      _bookmarks: bookmarks,
      _deepShare: deepEngagementShare({ likes, reposts, replies, quotes, bookmarks }),
      _bookmarkPermille: bookmarkPermille(impressions, bookmarks),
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
    return {
      ...row,
      list: extra?.list || 'matrix',
      status: extra?.status || '',
      growth: extra?._rangeGrowth ?? null,
      posts: row.posts7,
      impressions: row.impressions7,
      likes: extra?._likes ?? null,
      reposts: extra?._reposts ?? null,
      replies: extra?._replies ?? null,
      quotes: extra?._quotes ?? null,
      bookmarks: extra?._bookmarks ?? null,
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
  });

  let totalFollowers = null;
  let totalGrowth = null;
  let totalPosts = null;
  let totalImpressions = null;
  let totalLikes = null;
  let totalReposts = null;
  let totalReplies = null;
  let totalQuotes = null;
  let totalBookmarks = null;
  let totalViralAbsolute = 0;
  let totalViralRelative = 0;
  let anomalyCount = 0;
  const groupMap = new Map();

  for (const row of rows) {
    const extra = extraByHandle.get(row.handle);
    totalFollowers = addNullable(totalFollowers, row.followers);
    totalGrowth = addNullable(totalGrowth, row.growth);
    totalPosts = addNullable(totalPosts, row.posts);
    totalImpressions = addNullable(totalImpressions, row.impressions);
    totalLikes = addNullable(totalLikes, extra?._likes ?? null);
    totalReposts = addNullable(totalReposts, extra?._reposts ?? null);
    totalReplies = addNullable(totalReplies, extra?._replies ?? null);
    totalQuotes = addNullable(totalQuotes, extra?._quotes ?? null);
    totalBookmarks = addNullable(totalBookmarks, extra?._bookmarks ?? null);
    totalViralAbsolute += row.viralAbsolute || 0;
    totalViralRelative += row.viralRelative || 0;
    if (row.anomalies.length) anomalyCount += 1;

    const groupKey = row.group || '未分组';
    const grp = groupMap.get(groupKey) || {
      group: groupKey,
      accounts: 0,
      followers: null,
      posts: null,
      impressions: null,
      likes: null,
      reposts: null,
      replies: null,
      quotes: null,
      bookmarks: null,
    };
    grp.accounts += 1;
    grp.followers = addNullable(grp.followers, row.followers);
    grp.posts = addNullable(grp.posts, row.posts);
    grp.impressions = addNullable(grp.impressions, row.impressions);
    grp.likes = addNullable(grp.likes, extra?._likes ?? null);
    grp.reposts = addNullable(grp.reposts, extra?._reposts ?? null);
    grp.replies = addNullable(grp.replies, extra?._replies ?? null);
    grp.quotes = addNullable(grp.quotes, extra?._quotes ?? null);
    grp.bookmarks = addNullable(grp.bookmarks, extra?._bookmarks ?? null);
    groupMap.set(groupKey, grp);
  }

  const groups = [...groupMap.values()].map(grp => ({
    group: grp.group,
    accounts: grp.accounts,
    followers: grp.followers,
    posts: grp.posts,
    impressions: grp.impressions,
    engagementRate: rate(grp.impressions, [grp.likes, grp.reposts, grp.replies, grp.quotes, grp.bookmarks]),
    deepShare: deepEngagementShare({ likes: grp.likes, reposts: grp.reposts, replies: grp.replies, quotes: grp.quotes, bookmarks: grp.bookmarks }),
  })).sort((a, b) => (b.impressions || 0) - (a.impressions || 0));

  const matrixPosts = inWindowPosts.filter(p => listByHandle.get(p.handle) !== 'benchmark');
  const benchmarkPosts = inWindowPosts.filter(p => listByHandle.get(p.handle) === 'benchmark');
  const packTime = (list) => ({
    all: { slots6: buildTimeSlots(list), hours24: buildHourlyHeatmap(list) },
    zh: { slots6: buildTimeSlots(list.filter(p => p.lang === 'zh')), hours24: buildHourlyHeatmap(list.filter(p => p.lang === 'zh')) },
    en: { slots6: buildTimeSlots(list.filter(p => p.lang === 'en')), hours24: buildHourlyHeatmap(list.filter(p => p.lang === 'en')) },
  });

  return {
    range: meta.range,
    label: meta.label,
    rows,
    summary: {
      accounts: rows.length,
      followers: totalFollowers,
      growth: totalGrowth,
      posts: totalPosts,
      impressions: totalImpressions,
      engagementRate: rate(totalImpressions, [totalLikes, totalReposts, totalReplies, totalQuotes, totalBookmarks]),
      deepShare: deepEngagementShare({ likes: totalLikes, reposts: totalReposts, replies: totalReplies, quotes: totalQuotes, bookmarks: totalBookmarks }),
      bookmarkPermille: bookmarkPermille(totalImpressions, totalBookmarks),
      viralAbsolute: totalViralAbsolute,
      viralRelative: totalViralRelative,
      anomalyCount,
      groups,
    },
    trend: buildTrend(meta.range, inWindowPosts, now),
    timeSlots: {
      all: buildTimeSlots(inWindowPosts),
      matrix: buildTimeSlots(matrixPosts),
      benchmark: buildTimeSlots(benchmarkPosts),
    },
    timeAnalysis: {
      all: packTime(inWindowPosts),
      matrix: packTime(matrixPosts),
      benchmark: packTime(benchmarkPosts),
    },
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

export function loadMatrixBundle(db, now = new Date(), posts = null) {
  const accounts = db.prepare('SELECT * FROM watchlist WHERE enabled=1').all();
  const snapsByHandle = new Map();
  for (const account of accounts) {
    snapsByHandle.set(
      account.handle,
      db.prepare('SELECT fetched_at, followers, source FROM account_snapshots WHERE handle=? ORDER BY fetched_at').all(account.handle),
    );
  }
  const allPosts = posts || loadPosts(db, now, { days: 30 });
  const postsByHandle30d = new Map();
  for (const post of allPosts) {
    const list = postsByHandle30d.get(post.handle) || [];
    list.push(post);
    postsByHandle30d.set(post.handle, list);
  }
  const anomaliesByHandle = new Map();
  for (const account of accounts) {
    anomaliesByHandle.set(account.handle, detectAnomalies(account, postsByHandle30d.get(account.handle) || [], now));
  }
  return {
    '1d': buildView(accounts, snapsByHandle, allPosts, anomaliesByHandle, '1d', now),
    '7d': buildView(accounts, snapsByHandle, allPosts, anomaliesByHandle, '7d', now),
    '30d': buildView(accounts, snapsByHandle, allPosts, anomaliesByHandle, '30d', now),
  };
}

export function loadMatrix(db, now = new Date(), { range = '7d' } = {}) {
  const bundle = loadMatrixBundle(db, now);
  return (bundle[range] || bundle['7d']).rows;
}

export { KEPT };
