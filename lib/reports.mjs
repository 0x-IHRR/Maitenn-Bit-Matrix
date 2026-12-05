// 日报、周报、月报。只读已经清洗进库的帖和快照，不拉数。
import { shanghaiDay } from './schedule.mjs';
import { addDays } from './review.mjs';
import { weekBounds } from './week-window.mjs';
import { median, viralFlags } from './viral.mjs';

const DEAD = new Set(['dead', 'suspended', 'not_found']);

export function periodBounds(kind, now = new Date()) {
  const today = shanghaiDay(now);
  if (kind === 'day') return { kind, from: addDays(today, -1), until: today };
  if (kind === 'week') {
    // 统一按上海时间周六 00:00 至 次周五 23:59（右开到下周六 00:00）取最近完整周
    const win = weekBounds(now, { offset: -1 });
    return { kind, from: win.from, until: win.until };
  }
  if (kind === 'month') {
    const [year, month] = today.split('-').map(Number);
    const until = `${year}-${String(month).padStart(2, '0')}-01`;
    const from = month === 1 ? `${year - 1}-12-01` : `${year}-${String(month - 1).padStart(2, '0')}-01`;
    return { kind, from, until };
  }
  throw new Error('报告种类只能是 day、week 或 month');
}

export function periodLabel(from, until) {
  const short = (ymd) => {
    const [, month, day] = ymd.split('-');
    return `${Number(month)}/${Number(day)}`;
  };
  return `${short(from)}–${short(until)}`;
}

function boundIso(ymd) {
  return new Date(`${ymd}T00:00:00+08:00`).toISOString();
}

function previousBounds(bounds) {
  if (bounds.kind === 'day') return { ...bounds, from: addDays(bounds.from, -1), until: bounds.from };
  if (bounds.kind === 'week') return { ...bounds, from: addDays(bounds.from, -7), until: bounds.from };
  const [year, month] = bounds.from.split('-').map(Number);
  const from = month === 1 ? `${year - 1}-12-01` : `${year}-${String(month - 1).padStart(2, '0')}-01`;
  return { ...bounds, from, until: bounds.from };
}

function numeric(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function addNullable(sum, value) {
  const number = numeric(value);
  if (number == null) return sum;
  return (sum || 0) + number;
}

function rate(impressions, interactions) {
  if (impressions == null || impressions <= 0 || interactions == null) return null;
  return Math.round(interactions / impressions * 1000) / 10;
}

function snapshotAt(db, handle, untilIso) {
  return db.prepare(`SELECT followers, fetched_at FROM account_snapshots WHERE handle=? AND fetched_at<=? AND followers IS NOT NULL ORDER BY fetched_at DESC LIMIT 1`).get(handle, untilIso) || null;
}

function postsBetween(db, handle, startIso, endIso) {
  return db.prepare(`SELECT post_id, handle, kind, created_at, text, url FROM posts WHERE handle=? AND kind IN ('original','quote','self_reply') AND created_at>=? AND created_at<? ORDER BY created_at`).all(handle, startIso, endIso);
}

function latestSnap(db, postId) {
  return db.prepare('SELECT * FROM post_snapshots WHERE post_id=? ORDER BY fetched_at DESC LIMIT 1').get(postId) || null;
}

function accountRow(db, account, bounds) {
  const startIso = boundIso(bounds.from);
  const endIso = boundIso(bounds.until);
  const poolStart = new Date(Date.parse(endIso) - 28 * 864e5).toISOString();
  const periodPosts = postsBetween(db, account.handle, startIso, endIso);
  const pool = postsBetween(db, account.handle, poolStart, endIso);
  const snaps = new Map();
  for (const post of [...periodPosts, ...pool]) {
    if (!snaps.has(post.post_id)) snaps.set(post.post_id, latestSnap(db, post.post_id));
  }
  const impressionsOf = (post) => numeric(snaps.get(post.post_id)?.impressions);
  const counted = { original: 0, quote: 0, self_reply: 0 };
  let impressions = null;
  let interactions = null;
  let bookmarks = null;
  let viralAbsolute = 0;
  let viralRelative = 0;
  let top = null;
  const seen = [];
  const impressionValues = [];
  for (const post of periodPosts) {
    counted[post.kind] = (counted[post.kind] || 0) + 1;
    const snap = snaps.get(post.post_id);
    const views = impressionsOf(post);
    impressions = addNullable(impressions, views);
    bookmarks = addNullable(bookmarks, snap?.bookmarks);
    const parts = snap ? [snap.likes, snap.reposts, snap.replies, snap.quotes, snap.bookmarks].map(numeric) : [];
    if (parts.some(value => value != null)) interactions = addNullable(interactions, parts.reduce((sum, value) => sum + (value || 0), 0));
    const others = pool.filter(item => item.post_id !== post.post_id).map(impressionsOf).filter(value => value != null);
    const flags = viralFlags(views, others);
    if (flags.absolute) viralAbsolute += 1;
    if (flags.relative) viralRelative += 1;
    seen.push(views);
    if (views != null) impressionValues.push(views);
    if (views != null && (!top || views > top.impressions)) {
      top = {
        postId: post.post_id,
        url: post.url || '',
        text: post.text || '',
        impressions: views,
        likes: numeric(snap?.likes),
        reposts: numeric(snap?.reposts),
        replies: numeric(snap?.replies),
        quotes: numeric(snap?.quotes),
        bookmarks: numeric(snap?.bookmarks),
        dataTime: snap?.fetched_at || null,
        viral: flags,
      };
    }
  }
  const start = snapshotAt(db, account.handle, startIso);
  const end = snapshotAt(db, account.handle, endIso);
  const growth = start && end ? end.followers - start.followers : '无快照';
  const total = counted.original + counted.quote + counted.self_reply;
  return {
    handle: account.handle,
    displayName: account.display_name || '',
    group: account.group || '',
    list: account.list,
    status: account.status || '',
    followers: end ? end.followers : null,
    growth,
    posts: { ...counted, total },
    impressions: total && impressions == null ? null : (impressions || 0),
    interactions: total && interactions == null ? null : (interactions || 0),
    bookmarks: total && bookmarks == null ? null : (bookmarks || 0),
    engagementRate: rate(total && impressions == null ? null : (impressions || 0), total && interactions == null ? null : (interactions || 0)),
    top,
    viralAbsolute,
    viralRelative,
    impressionValues,
    median: bounds.kind === 'day' ? null : median(seen.filter(value => value != null)),
    dataTime: end?.fetched_at || top?.dataTime || null,
  };
}

function sumField(rows, key) {
  if (!rows.length) return 0;
  if (rows.every(row => row[key] == null)) return null;
  return rows.reduce((sum, row) => sum + (typeof row[key] === 'number' ? row[key] : 0), 0);
}

function sumGrowth(rows) {
  if (!rows.length) return 0;
  if (rows.every(row => row.growth === '无快照')) return '无快照';
  return rows.reduce((sum, row) => sum + (typeof row.growth === 'number' ? row.growth : 0), 0);
}

function difference(current, previous) {
  if (typeof current !== 'number' || typeof previous !== 'number') return null;
  return current - previous;
}

export function buildReport(db, kind, now = new Date()) {
  const bounds = periodBounds(kind, now);
  const accounts = db.prepare(`SELECT * FROM watchlist WHERE enabled=1 AND list='matrix' ORDER BY handle`).all();
  const rows = accounts.map(account => accountRow(db, account, bounds));
  const previousRows = accounts.map(account => accountRow(db, account, previousBounds(bounds)));
  const prevByHandle = new Map(previousRows.map(r => [r.handle, r]));
  const pct = (cur, prev) => (cur != null && prev != null && prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);
  for (const row of rows) {
    const prev = prevByHandle.get(row.handle);
    row.compare = {
      posts: difference(row.posts.total, prev?.posts?.total),
      postsPct: pct(row.posts.total, prev?.posts?.total),
      impressions: difference(row.impressions, prev?.impressions),
      impressionsPct: pct(row.impressions, prev?.impressions),
      prevImpressions: prev?.impressions ?? null,
    };
  }
  const impressions = sumField(rows, 'impressions');
  const interactions = sumField(rows, 'interactions');
  const bookmarks = sumField(rows, 'bookmarks');
  const bookmarkPermille = impressions != null && impressions > 0 && bookmarks != null
    ? Math.round((bookmarks / impressions) * 100000) / 100
    : null;
  const posts = rows.reduce((sum, row) => sum + row.posts.total, 0);
  const previousPosts = previousRows.reduce((sum, row) => sum + row.posts.total, 0);
  const growth = sumGrowth(rows);
  const previousGrowth = sumGrowth(previousRows);
  const medians = [];
  if (kind !== 'day') {
    for (const row of rows) {
      const startIso = boundIso(bounds.from);
      const endIso = boundIso(bounds.until);
      for (const post of postsBetween(db, row.handle, startIso, endIso)) {
        const snap = latestSnap(db, post.post_id);
        const views = numeric(snap?.impressions);
        if (views != null) medians.push(views);
      }
    }
  }
  const previousImpressions = sumField(previousRows, 'impressions');
  return {
    kind,
    from: bounds.from,
    until: bounds.until,
    label: periodLabel(bounds.from, bounds.until),
    accountsOnline: accounts.filter(account => !DEAD.has(account.status)).length,
    accountsDead: accounts.filter(account => DEAD.has(account.status)).length,
    followers: sumField(rows, 'followers'),
    growth,
    posts,
    kinds: {
      original: rows.reduce((sum, row) => sum + row.posts.original, 0),
      quote: rows.reduce((sum, row) => sum + row.posts.quote, 0),
      self_reply: rows.reduce((sum, row) => sum + row.posts.self_reply, 0),
    },
    impressions,
    interactions,
    bookmarks,
    bookmarkPermille,
    engagementRate: rate(impressions, interactions),
    viralAbsolute: rows.reduce((sum, row) => sum + row.viralAbsolute, 0),
    viralRelative: rows.reduce((sum, row) => sum + row.viralRelative, 0),
    median: kind === 'day' ? null : median(medians),
    compare: {
      posts: difference(posts, previousPosts),
      postsPct: pct(posts, previousPosts),
      impressions: difference(impressions, previousImpressions),
      impressionsPct: pct(impressions, previousImpressions),
      growth: difference(typeof growth === 'number' ? growth : null, typeof previousGrowth === 'number' ? previousGrowth : null),
    },
    rows,
    unavailable: ['主页访问', '链接点击'],
    conversion: null,
    note: '问题分析和调整措施留空，这一步不自动写。',
  };
}

export function rebuildReports(db, now = new Date()) {
  const builtAt = now.toISOString();
  const saved = [];
  for (const kind of ['day', 'week', 'month']) {
    const report = buildReport(db, kind, now);
    const period = `${report.from}..${report.until}`;
    db.prepare(`DELETE FROM reports WHERE kind=? AND period=? AND scope='all'`).run(kind, period);
    db.prepare(`INSERT INTO reports (kind, period, scope, data_json, built_at, data_time, sources, stale) VALUES (?,?,?,?,?,?,?,0)`).run(
      kind, period, 'all', JSON.stringify(report), builtAt, builtAt, 'A',
    );
    saved.push(report);
  }
  return saved;
}

export function loadStoredReports(db, now = new Date()) {
  const out = {};
  for (const kind of ['day', 'week', 'month']) {
    const bounds = periodBounds(kind, now);
    const row = db.prepare(`SELECT data_json, built_at FROM reports WHERE kind=? AND period=? AND scope='all' ORDER BY id DESC LIMIT 1`).get(kind, `${bounds.from}..${bounds.until}`);
    out[kind] = row ? { ...JSON.parse(row.data_json), builtAt: row.built_at } : null;
  }
  return out;
}

export function dramaViralText(impressions) {
  const count = impressions.filter(value => typeof value === 'number' && value > 200000).length;
  return count ? `是（${count}）` : '否';
}
