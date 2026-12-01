// 把历史快照收进 L1。来源记 legacy。缺回复字段的帖记 legacy，不进发帖数。
import fs from 'node:fs';
import path from 'node:path';
import { readDramaSheet } from './drama-sheet.mjs';

const SUSPENDED = /User has been suspended:\s*\[([^\]]+)\]/i;

function emptyReport() {
  return {
    files: 0,
    accountSnapshots: 0,
    accountDuplicates: 0,
    postSnapshots: 0,
    postDuplicates: 0,
    legacyPosts: 0,
    repostsDropped: 0,
    suspendedSignals: 0,
    notListed: 0,
    watchlistUpdated: 0,
    unclassified: 0,
  };
}

function handleOf(label) {
  const match = String(label || '').match(/@([A-Za-z0-9_]{1,15})\s*$/);
  return match ? match[1] : '';
}

function shanghaiIso(date, time) {
  const day = String(date || '').trim();
  const clock = String(time || '00:00').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{1,2}:\d{2}$/.test(clock)) return '';
  const [hour, minute] = clock.split(':');
  const parsed = new Date(`${day}T${hour.padStart(2, '0')}:${minute}:00+08:00`);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function periodEndIso(label, year) {
  const match = String(label || '').match(/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?\s*$/);
  if (!match || !year) return '';
  const [, month, day, hour = '0', minute = '00'] = match;
  const parsed = new Date(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${minute}:00+08:00`);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function accountStatus(account) {
  const error = String(account.error || '');
  if (account.status === 'suspended' || SUSPENDED.test(error)) return 'suspended';
  if (account.status === 'not_found' || /not found/i.test(error)) return 'not_found';
  if (account.protected === true) return 'protected';
  return 'ok';
}

function postsOf(account) {
  if (Array.isArray(account.posts)) return account.posts;
  if (account.latest_post) return [account.latest_post];
  return [];
}

export function eventsFromJson(text) {
  const body = JSON.parse(text);
  const fetchedAt = new Date(body.as_of || '').toISOString();
  if (!body.as_of || Number.isNaN(Date.parse(fetchedAt))) throw new Error('快照缺少 as_of');
  const events = [];
  for (const account of body.accounts || []) {
    const handle = String(account.username || '').replace(/^@/, '');
    if (!handle) continue;
    events.push({
      type: 'account',
      handle,
      userId: account.id ? String(account.id) : '',
      name: account.name || account.type || '',
      fetchedAt,
      status: accountStatus(account),
      followers: typeof account.followers_count === 'number' ? account.followers_count : null,
      following: typeof account.following_count === 'number' ? account.following_count : null,
      tweets: typeof account.post_count === 'number' ? account.post_count : null,
      posts: postsOf(account),
    });
  }
  return events;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1; }
        else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(item => item.some(value => value !== ''));
}

export function eventsFromCsv(text, year) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const header = rows[0].map(item => item.trim());
  const index = (name) => header.indexOf(name);
  const events = [];
  if (header.includes('date') && header.includes('account') && header.includes('followers')) {
    for (const row of rows.slice(1)) {
      const handle = handleOf(row[index('account')]);
      const followers = Number(row[index('followers')]);
      const fetchedAt = shanghaiIso(row[index('date')], row[index('time')]);
      if (!handle || !fetchedAt || !Number.isFinite(followers)) continue;
      events.push({ type: 'account', handle, userId: row[index('user id')] || '', name: '', fetchedAt, status: 'ok', followers, following: null, tweets: null, posts: [] });
    }
    return events;
  }
  if (header.includes('账号') && header.includes('当前粉丝量')) {
    for (const row of rows.slice(1)) {
      const handle = handleOf(row[index('账号')]);
      const followers = Number(row[index('当前粉丝量')]);
      const fetchedAt = periodEndIso(row[index('周期(统计窗口)')], year);
      if (!handle || !fetchedAt || !Number.isFinite(followers)) continue;
      events.push({ type: 'account', handle, userId: '', name: '', fetchedAt, status: 'ok', followers, following: null, tweets: null, posts: [] });
    }
  }
  return events;
}

export function eventsFromXlsx(file, year) {
  const book = readDramaSheet(file);
  const events = book.snapshots.map(row => {
    const handle = handleOf(row.account);
    const followers = Number(row.followers);
    const fetchedAt = shanghaiIso(row.date, row.time);
    if (!handle || !fetchedAt || !Number.isFinite(followers)) return null;
    return { type: 'account', handle, userId: row['user id'] || '', name: '', fetchedAt, status: 'ok', followers, following: null, tweets: null, posts: [] };
  }).filter(Boolean);
  for (const row of book.weekly) {
    const handle = handleOf(row['账号']);
    const followers = Number(row['当前粉丝量']);
    const fetchedAt = periodEndIso(row['周期(统计窗口)'], year);
    if (!handle || !fetchedAt || !Number.isFinite(followers)) continue;
    events.push({ type: 'account', handle, userId: '', name: '', fetchedAt, status: 'ok', followers, following: null, tweets: null, posts: [] });
  }
  return events;
}

function loadEvents(file, year) {
  const lower = file.toLowerCase();
  if (lower.endsWith('.json')) return eventsFromJson(fs.readFileSync(file, 'utf8'));
  if (lower.endsWith('.csv')) return eventsFromCsv(fs.readFileSync(file, 'utf8'), year);
  if (lower.endsWith('.xlsx')) return eventsFromXlsx(file, year);
  throw new Error(`不认识的历史文件：${path.basename(file)}`);
}

function batchYear(files) {
  for (const file of files) {
    if (!file.toLowerCase().endsWith('.json')) continue;
    try {
      const body = JSON.parse(fs.readFileSync(file, 'utf8'));
      const year = Number(String(body.as_of || '').slice(0, 4));
      if (year >= 2000) return year;
    } catch { /* 下一份 */ }
  }
  return new Date().getFullYear();
}

function nextFailure(previous, incoming, when) {
  const fail = (previous?.status === incoming || previous?.status === 'dead' ? (previous.fail_streak || 0) : 0) + 1;
  if (fail >= 2) return { status: 'dead', fail, detail: incoming === 'suspended' ? '已封禁' : '已注销', since: when };
  return { status: incoming, fail, detail: incoming === 'suspended' ? '已封禁' : '查无此号', since: previous?.status === incoming ? previous.status_since : when };
}

function applyAccount(db, event, dryRun, stats, seenAccounts, seenPosts) {
  const accountKey = `${event.handle.toLowerCase()}\t${event.fetchedAt}`;
  const duplicate = seenAccounts.has(accountKey) || db.prepare('SELECT 1 AS ok FROM account_snapshots WHERE handle=? AND fetched_at=?').get(event.handle, event.fetchedAt);
  if (duplicate) {
    stats.accountDuplicates += 1;
    seenAccounts.add(accountKey);
    applyPosts(db, event, dryRun, stats, seenPosts);
    return;
  }
  seenAccounts.add(accountKey);
  stats.accountSnapshots += 1;
  if (event.status === 'suspended') stats.suspendedSignals += 1;
  const listed = db.prepare('SELECT * FROM watchlist WHERE handle=?').get(event.handle);
  if (!listed) stats.notListed += 1;
  else stats.watchlistUpdated += 1;
  if (dryRun) {
    applyPosts(db, event, dryRun, stats, seenPosts);
    return;
  }
  db.prepare(`INSERT INTO account_snapshots (handle, user_id, run_id, source, fetched_at, followers, following, tweet_count, status) VALUES (?,?, 'legacy', 'legacy', ?, ?, ?, ?, ?)`).run(
    event.handle, event.userId || null, event.fetchedAt, event.followers, event.following, event.tweets, event.status,
  );
  if (listed && (event.status === 'suspended' || event.status === 'not_found')) {
    const next = nextFailure(listed, event.status, event.fetchedAt);
    db.prepare(`UPDATE watchlist SET status=?, status_detail=?, status_since=?, fail_streak=?, user_id=COALESCE(NULLIF(user_id,''), ?), updated_at=?, updated_by='legacy' WHERE handle=?`).run(
      next.status, next.detail, next.since, next.fail, event.userId || null, event.fetchedAt, event.handle,
    );
  } else if (listed && event.status === 'ok') {
    db.prepare(`UPDATE watchlist SET status=CASE WHEN status IS NULL OR status IN ('pending','') THEN 'ok' ELSE status END, status_detail=CASE WHEN status IS NULL OR status IN ('pending','') THEN '' ELSE status_detail END, user_id=COALESCE(NULLIF(user_id,''), ?), display_name=CASE WHEN ? = '' THEN display_name WHEN display_name IS NULL OR display_name='' OR updated_by IN ('legacy','seed') THEN ? ELSE display_name END, last_ok_at=CASE WHEN last_ok_at IS NULL OR last_ok_at < ? THEN ? ELSE last_ok_at END, updated_at=?, updated_by=CASE WHEN ? = '' THEN updated_by WHEN display_name IS NULL OR display_name='' OR updated_by IN ('legacy','seed') THEN 'legacy' ELSE updated_by END WHERE handle=?`).run(
      event.userId || null, event.name || '', event.name || '', event.fetchedAt, event.fetchedAt, event.fetchedAt, event.name || '', event.handle,
    );
  }
  applyPosts(db, event, dryRun, stats, seenPosts);
}

function applyPosts(db, event, dryRun, stats, seenPosts) {
  for (const post of event.posts || []) {
    if (post.is_repost === true) {
      stats.repostsDropped += 1;
      continue;
    }
    const postId = String(post.id || '');
    if (!postId) continue;
    const hasReplyFields = post.in_reply_to_user_id != null || post.conversation_id != null || (Array.isArray(post.referenced_tweets) && post.referenced_tweets.length);
    if (!hasReplyFields) stats.unclassified += 1;
    const postKey = `${postId}\t${event.fetchedAt}`;
    const duplicate = seenPosts.has(postKey) || db.prepare('SELECT 1 AS ok FROM post_snapshots WHERE post_id=? AND fetched_at=?').get(postId, event.fetchedAt);
    if (duplicate) {
      seenPosts.add(postKey);
      stats.postDuplicates += 1;
      continue;
    }
    seenPosts.add(postKey);
    stats.postSnapshots += 1;
    const existing = db.prepare('SELECT kind FROM posts WHERE post_id=?').get(postId);
    if (!existing) stats.legacyPosts += 1;
    if (dryRun) continue;
    const created = new Date(post.created_at || event.fetchedAt).toISOString();
    const url = post.url || `https://x.com/${event.handle}/status/${postId}`;
    const text = post.text || '';
    if (!existing) {
      db.prepare(`INSERT INTO posts (post_id, handle, user_id, kind, created_at, text, url, first_seen, last_fetched) VALUES (?,?,?,?,?,?,?,?,?)`).run(
        postId, event.handle, event.userId || null, 'legacy', created, text, url, event.fetchedAt, event.fetchedAt,
      );
    } else if (!['original', 'quote', 'self_reply'].includes(existing.kind)) {
      db.prepare(`UPDATE posts SET handle=?, user_id=COALESCE(NULLIF(user_id,''), ?), text=CASE WHEN text IS NULL OR text='' THEN ? ELSE text END, url=?, last_fetched=CASE WHEN last_fetched IS NULL OR last_fetched < ? THEN ? ELSE last_fetched END WHERE post_id=?`).run(
        event.handle, event.userId || null, text, url, event.fetchedAt, event.fetchedAt, postId,
      );
    }
    const number = (value) => (typeof value === 'number' ? value : null);
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'legacy', 'legacy', ?, ?, ?, ?, ?, ?, ?)`).run(
      postId, event.fetchedAt, number(post.impression_count), number(post.like_count), number(post.repost_count), number(post.reply_count), number(post.quote_count), number(post.bookmark_count),
    );
  }
}

export function ingestLegacy({ db, files, dryRun = false } = {}) {
  const list = [...files];
  const year = batchYear(list);
  const events = [];
  for (const file of list) events.push(...loadEvents(file, year));
  events.sort((a, b) => a.fetchedAt.localeCompare(b.fetchedAt) || a.handle.localeCompare(b.handle));
  const stats = emptyReport();
  stats.files = list.length;
  const seenAccounts = new Set();
  const seenPosts = new Set();
  const apply = () => {
    for (const event of events) applyAccount(db, event, dryRun, stats, seenAccounts, seenPosts);
  };
  if (dryRun) apply();
  else {
    db.exec('BEGIN IMMEDIATE');
    try {
      apply();
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 已经回滚 */ }
      throw error;
    }
  }
  stats.dryRun = dryRun;
  return stats;
}
