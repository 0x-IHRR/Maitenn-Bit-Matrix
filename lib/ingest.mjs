// 读入原始 JSON，转成 x-feed/v1，清洗后写入 L0 / L1。一个账号失败不影响其他账号。
import fs from 'node:fs';
import path from 'node:path';
import { matchUsers, normalizePostPage, normalizeUsers, transportFailed } from '../adapters/a-xtools.mjs';
import { buildXFeed, classifyAll, emptyDropped, postUrl } from './clean.mjs';
import { transaction } from './db.mjs';
import { maxSnowflake, minSnowflake } from './ids.mjs';
import { readPlan } from './plan.mjs';
import { rebuildReports } from './reports.mjs';
import { addNotice, exportCsv, renameHandle } from './watchlist.mjs';

function pageNames(saveAs, maxPages) {
  const stem = String(saveAs).replace(/\.json$/, '');
  const names = [`${stem}.json`];
  for (let page = 2; page <= maxPages; page += 1) names.push(`${stem}-${page}.json`);
  return names;
}

function readPages(rawDir, call) {
  const maxPages = call.args?.max_pages || 1;
  const pages = [];
  for (const name of pageNames(call.save_as, maxPages)) {
    const file = path.join(rawDir, name);
    if (!fs.existsSync(file)) break;
    pages.push({ name, body: JSON.parse(fs.readFileSync(file, 'utf8')) });
  }
  return pages;
}

function loadRoots(db) {
  const roots = new Map();
  for (const row of db.prepare('SELECT conversation_id, author_id FROM conversation_roots').all()) roots.set(String(row.conversation_id), String(row.author_id));
  return roots;
}

function loadPosts(db) {
  return db.prepare('SELECT post_id, user_id, conversation_id FROM posts').all().map(row => ({
    post_id: String(row.post_id),
    user_id: row.user_id ? String(row.user_id) : null,
    conversation_id: row.conversation_id ? String(row.conversation_id) : null,
  }));
}

function shanghaiStamp(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).formatToParts(date);
  const pick = (type) => Number(parts.find(item => item.type === type).value);
  return `${pick('month')}/${pick('day')}`;
}

function nextStatus(previous, incoming, now) {
  if (incoming === 'ok' || incoming === 'protected') return { status: incoming, fail: 0, detail: incoming === 'protected' ? '仅粉丝' : '', since: now };
  if (incoming === 'posts_error') return { status: 'posts_error', fail: previous?.fail_streak || 0, detail: '帖子未更新', since: previous?.status_since || now };
  if (incoming === 'suspended' || incoming === 'not_found') {
    const fail = (previous?.status === incoming || previous?.status === 'dead' ? (previous.fail_streak || 0) : 0) + 1;
    if (fail >= 2) {
      return { status: 'dead', fail, detail: incoming === 'suspended' ? '已封禁' : '已注销', since: now };
    }
    return { status: incoming, fail, detail: incoming === 'suspended' ? '已封禁' : '查无此号', since: previous?.status === incoming ? previous.status_since : now };
  }
  return { status: incoming, fail: previous?.fail_streak || 0, detail: '', since: now };
}

const KEEP_FAILURE = new Set(['suspended', 'dead', 'protected', 'not_found', 'invalid_handle']);

function noteFailure(userResults, handle, error) {
  const key = String(handle).toLowerCase();
  const prev = userResults.get(key);
  if (prev && KEEP_FAILURE.has(prev.status)) return;
  userResults.set(key, {
    handle: prev?.handle || handle,
    user_id: prev?.user_id || null,
    status: 'posts_error',
    error,
    protected: prev?.protected === true,
    followers: prev?.followers ?? null,
    following: prev?.following ?? null,
    tweet_count: prev?.tweet_count ?? null,
  });
}

function rememberRoot(roots, tweet) {
  if (tweet?.conversation_id && tweet.post_id === tweet.conversation_id && tweet.user_id) roots.set(String(tweet.conversation_id), String(tweet.user_id));
}

export function ingestRun({ db, dataDir, runId, rawDir, plan, fetchedAt } = {}) {
  const resolved = plan || readPlan(dataDir, runId);
  if (resolved.action === 'skip') return { runId: resolved.run_id, status: 'skipped', reason: resolved.reason };
  const dir = rawDir || path.join(dataDir, 'raw', resolved.run_id);
  const at = fetchedAt || resolved.generated_at || new Date().toISOString();
  const metaFile = path.join(dir, '_meta.json');
  let meta = {};
  if (fs.existsSync(metaFile)) meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const fetched = meta.fetched_at || at;
  const roots = loadRoots(db);
  const knownPosts = loadPosts(db);
  const dropped = emptyDropped();
  const errors = [];
  const feedAccounts = [];
  const feedPosts = [];
  const pending = [];
  let postsSeen = 0;
  let accountsOk = 0;
  let accountsFailed = 0;
  const rawRows = [];
  const userResults = new Map();
  const postBuckets = new Map();
  const idLookups = [];

  for (const skipped of resolved.skipped_accounts || []) {
    if (skipped.code === 'invalid_handle') {
      db.prepare(`UPDATE watchlist SET status='invalid_handle', status_detail='格式不对', status_since=COALESCE(status_since, ?), updated_at=?, updated_by='ingest' WHERE handle=?`).run(fetched, fetched, skipped.handle);
      errors.push({ handle: skipped.handle, stage: 'users', code: 'invalid_handle', detail: '格式不对，未进入请求' });
      accountsFailed += 1;
    }
  }

  for (const call of resolved.calls || []) {
    const pages = readPages(dir, call);
    if (!pages.length) {
      rawRows.push({ seq: call.seq, call: call.call, args: call.args, ok: 0, body: null, error: '缺少原始文件' });
      errors.push({ handle: call.handle || null, stage: call.call === 'get_users_by_usernames' ? 'users' : 'posts', code: 'missing_raw', detail: call.save_as });
      for (const handle of call.args?.usernames || (call.handle ? [call.handle] : [])) noteFailure(userResults, handle, '缺少原始文件');
      continue;
    }
    pages.forEach((page, index) => {
      const failed = transportFailed(page.body);
      rawRows.push({ seq: call.seq + index / 10, call: call.call, args: call.args, ok: failed ? 0 : 1, body: page.body });
    });
    if (pages.some(page => transportFailed(page.body)) && pages.every(page => transportFailed(page.body))) {
      for (const handle of call.args?.usernames || (call.handle ? [call.handle] : [])) noteFailure(userResults, handle, '这一调用没有返回数据');
      continue;
    }
    if (call.call === 'get_users_by_usernames') {
      for (const account of matchUsers(call.args.usernames || [], pages[0].body)) userResults.set(account.handle.toLowerCase(), account);
    } else if (call.call === 'get_users_by_id') {
      idLookups.push({ ids: (call.args?.ids || []).map(String), body: pages[0].body });
    } else if (call.call === 'get_users_posts' || call.call === 'get_posts_by_ids') {
      const bucket = { tweets: [], included: [], truncated: false, handle: call.handle || null };
      pages.forEach((page, index) => {
        const parsed = normalizePostPage(page.body, fetched);
        bucket.tweets.push(...parsed.tweets);
        bucket.included.push(...parsed.included);
        for (const error of parsed.errors) errors.push({ handle: call.handle || null, stage: 'posts', code: error.code, detail: error.detail });
        if (index === pages.length - 1 && parsed.next && pages.length >= (call.args?.max_pages || 4)) bucket.truncated = true;
      });
      const key = call.handle ? call.handle.toLowerCase() : `ids:${call.seq}`;
      postBuckets.set(key, bucket);
    }
  }

  const renames = [];
  for (const lookup of idLookups) {
    const parsed = normalizeUsers(lookup.body);
    const foundIds = new Set(parsed.accounts.map(account => account.user_id));
    for (const account of parsed.accounts) {
      const row = db.prepare('SELECT * FROM watchlist WHERE user_id=?').get(account.user_id);
      if (!row) continue;
      if (row.handle.toLowerCase() !== account.handle.toLowerCase()) renames.push({ from: row.handle, to: account.handle });
      else userResults.set(row.handle.toLowerCase(), { ...account, status: account.protected ? 'protected' : 'ok' });
    }
    for (const id of lookup.ids) {
      if (foundIds.has(id)) continue;
      const row = db.prepare('SELECT * FROM watchlist WHERE user_id=?').get(id);
      if (!row) continue;
      userResults.set(row.handle.toLowerCase(), { handle: row.handle, user_id: id, status: 'not_found', error: '按编号也查不到', protected: false, followers: null, following: null, tweet_count: null });
    }
  }

  const accountPlans = new Map((resolved.accounts || []).map(account => [account.handle.toLowerCase(), account]));
  for (const account of accountPlans.values()) {
    if (!userResults.has(account.handle.toLowerCase()) && account.user_id) {
      userResults.set(account.handle.toLowerCase(), { handle: account.handle, user_id: account.user_id, status: 'ok', protected: false, followers: null, following: null, tweet_count: null, error: null, unchanged: true });
    }
  }

  for (const bucket of postBuckets.values()) for (const tweet of [...bucket.tweets, ...bucket.included]) rememberRoot(roots, tweet);

  const byHandleTweets = new Map();
  for (const [key, bucket] of postBuckets) {
    if (!key.startsWith('ids:')) byHandleTweets.set(key, bucket);
  }
  const idRefresh = [...postBuckets.values()].filter(bucket => !bucket.handle).flatMap(bucket => bucket.tweets);

  const summaries = [];
  for (const [key, result] of userResults) {
    const planned = accountPlans.get(key);
    const handle = planned?.handle || result.handle;
    const previous = db.prepare('SELECT * FROM watchlist WHERE handle=?').get(handle);
    let status = result.status;
    if (result.unchanged && previous) status = previous.status || 'ok';
    const postsBucket = byHandleTweets.get(key);
    const step = nextStatus(previous, status === 'ok' && result.protected ? 'protected' : status, fetched);
    const ownTweets = (postsBucket?.tweets || []).filter(tweet => !result.user_id || !tweet.user_id || tweet.user_id === String(result.user_id || previous?.user_id || ''));
    postsSeen += ownTweets.length;
    const extra = [...knownPosts, ...(postsBucket?.included || [])];
    let classified = { kept: [], dropped: emptyDropped(), pending: [] };
    if (step.status === 'ok' || step.status === 'posts_error') {
      const userId = result.user_id || previous?.user_id;
      if (userId && ownTweets.length) classified = classifyAll(ownTweets, { userId: String(userId), extraPosts: extra, roots });
    }
    for (const name of ['reply_to_others', 'reply_to_commenters', 'retweet']) dropped[name] += classified.dropped[name];
    pending.push(...classified.pending.map(tweet => ({ ...tweet, handle })));
    const seenIds = ownTweets.map(tweet => tweet.post_id);
    const newest = maxSnowflake(seenIds) || previous?.newest_id || null;
    const oldest = minSnowflake(seenIds);
    const truncated = Boolean(postsBucket?.truncated);
    summaries.push({
      handle,
      list: planned?.list || previous?.list || 'matrix',
      group: planned?.group || previous?.group || '',
      displayName: planned?.display_name || previous?.display_name || '',
      profileName: String(result.name || '').trim(),
      avatarUrl: String(result.avatar_url || '').trim(),
      userId: result.user_id || previous?.user_id || null,
      status: step.status,
      fail: step.fail,
      detail: step.detail,
      since: step.since,
      followers: result.unchanged ? null : result.followers,
      following: result.unchanged ? null : result.following,
      tweetCount: result.unchanged ? null : result.tweet_count,
      protected: result.protected === true,
      error: result.error || null,
      kept: step.status === 'suspended' || step.status === 'dead' || step.status === 'protected' ? [] : classified.kept,
      newest,
      backfill: truncated ? oldest : null,
      snapshot: !result.unchanged && (result.followers != null || step.status !== 'ok'),
    });
    if (step.status === 'ok' || step.status === 'protected') accountsOk += 1;
    else accountsFailed += 1;
    feedAccounts.push({
      handle,
      user_id: result.user_id || previous?.user_id || null,
      status: step.status,
      followers: result.followers,
      following: result.following,
      tweet_count: result.tweet_count,
      protected: result.protected === true,
      fetched_at: fetched,
      error: result.error || null,
    });
  }

  for (const tweet of idRefresh) {
    const existing = db.prepare('SELECT handle, user_id, kind FROM posts WHERE post_id=?').get(tweet.post_id);
    if (!existing) continue;
    feedPosts.push({ ...tweet, handle: existing.handle, kind: existing.kind, url: postUrl(existing.handle, tweet.post_id) });
  }
  for (const summary of summaries) {
    for (const tweet of summary.kept) {
      feedPosts.push({ ...tweet, handle: summary.handle, url: postUrl(summary.handle, tweet.post_id) });
      rememberRoot(roots, tweet);
    }
  }

  const finished = new Date().toISOString();
  const postsKept = summaries.reduce((sum, item) => sum + item.kept.length, 0);
  const status = pending.length || rawRows.some(row => !row.ok) || accountsFailed ? 'partial' : 'ok';
  const feed = buildXFeed({
    runId: resolved.run_id,
    startedAt: resolved.generated_at,
    finishedAt: finished,
    lists: resolved.lists,
    quota: meta.quota || resolved.quota || null,
    accounts: feedAccounts,
    posts: feedPosts.map(tweet => ({
      post_id: tweet.post_id,
      user_id: tweet.user_id,
      handle: tweet.handle,
      kind: tweet.kind,
      created_at: tweet.created_at,
      text: tweet.text,
      url: tweet.url,
      conversation_id: tweet.conversation_id,
      in_reply_to_user_id: tweet.in_reply_to_user_id,
      impressions: tweet.impressions,
      likes: tweet.likes,
      reposts: tweet.reposts,
      replies: tweet.replies,
      quotes: tweet.quotes,
      bookmarks: tweet.bookmarks,
      fetched_at: fetched,
    })),
    dropped,
    errors,
  });

  const appliedRenames = [];
  let filledNames = 0;
  transaction(db, () => {
    for (const rename of renames) {
      const applied = renameHandle(db, rename.from, rename.to, fetched);
      if (applied.ok && !applied.same) appliedRenames.push(applied);
    }
    db.prepare('DELETE FROM raw_pulls WHERE run_id=?').run(resolved.run_id);
    db.prepare('DELETE FROM account_snapshots WHERE run_id=?').run(resolved.run_id);
    db.prepare('DELETE FROM post_snapshots WHERE run_id=?').run(resolved.run_id);
    const insertRaw = db.prepare('INSERT INTO raw_pulls (run_id, seq, source, call, args_json, ok, response_json, fetched_at) VALUES (?,?,?,?,?,?,?,?)');
    rawRows.forEach((row, index) => insertRaw.run(resolved.run_id, index + 1, 'A', row.call, JSON.stringify(row.args || {}), row.ok, row.body ? JSON.stringify(row.body) : null, fetched));
    const insertSnap = db.prepare('INSERT INTO account_snapshots (handle, user_id, run_id, source, fetched_at, followers, following, tweet_count, status) VALUES (?,?,?,?,?,?,?,?,?)');
    const updateAccount = db.prepare(`UPDATE watchlist SET user_id=COALESCE(?, user_id), display_name=CASE WHEN COALESCE(display_name,'')='' AND ?<>'' THEN ? ELSE display_name END, avatar_url=CASE WHEN ?<>'' THEN ? ELSE avatar_url END, status=CASE WHEN status='warming' AND ?='ok' THEN 'warming' ELSE ? END, status_detail=CASE WHEN status='warming' AND ?='ok' THEN status_detail ELSE ? END, status_since=?, fail_streak=?, last_ok_at=CASE WHEN ?='ok' THEN ? ELSE last_ok_at END, newest_id=COALESCE(?, newest_id), backfill_until_id=?, updated_at=?, updated_by='ingest' WHERE handle=?`);
    for (const summary of summaries) {
      if (summary.followers != null || summary.status !== 'ok') insertSnap.run(summary.handle, summary.userId, resolved.run_id, 'A', fetched, summary.followers, summary.following, summary.tweetCount, summary.status);
      if (!summary.displayName && summary.profileName) filledNames += 1;
      updateAccount.run(summary.userId, summary.profileName, summary.profileName, summary.avatarUrl || '', summary.avatarUrl || '', summary.status, summary.status, summary.status, summary.detail, summary.since, summary.fail, summary.status, fetched, summary.newest, summary.backfill, fetched, summary.handle);
      const log = db.prepare('INSERT INTO watchlist_log (at, by, action, handle, before_json, after_json) VALUES (?,?,?,?,?,?)');
      log.run(fetched, 'ingest', 'status', summary.handle, null, JSON.stringify({ status: summary.status, fail: summary.fail }));
    }
    const upsertPost = db.prepare(`INSERT INTO posts (post_id, handle, user_id, kind, created_at, text, url, conversation_id, in_reply_to_user_id, first_seen, last_fetched)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(post_id) DO UPDATE SET handle=excluded.handle, user_id=excluded.user_id, kind=excluded.kind, text=excluded.text, url=excluded.url, conversation_id=excluded.conversation_id, in_reply_to_user_id=excluded.in_reply_to_user_id, last_fetched=excluded.last_fetched`);
    const insertPostSnap = db.prepare('INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const tweet of feed.posts) {
      if (!tweet.kind) continue;
      upsertPost.run(tweet.post_id, tweet.handle, tweet.user_id, tweet.kind, tweet.created_at, tweet.text, tweet.url, tweet.conversation_id, tweet.in_reply_to_user_id, fetched, fetched);
      insertPostSnap.run(tweet.post_id, resolved.run_id, 'A', fetched, tweet.impressions, tweet.likes, tweet.reposts, tweet.replies, tweet.quotes, tweet.bookmarks);
    }
    const upsertRoot = db.prepare(`INSERT INTO conversation_roots (conversation_id, author_id, checked_at) VALUES (?,?,?)
      ON CONFLICT(conversation_id) DO UPDATE SET author_id=excluded.author_id, checked_at=excluded.checked_at`);
    for (const [conversationId, authorId] of roots) if (authorId) upsertRoot.run(conversationId, authorId, fetched);
    db.prepare('DELETE FROM runs WHERE run_id=?').run(resolved.run_id);
    db.prepare(`INSERT INTO runs (run_id, source, lists, started_at, finished_at, calls, accounts_ok, accounts_failed, posts_seen, posts_kept, quota_day_left, status, note, slot, slots)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      resolved.run_id, 'A', JSON.stringify(resolved.lists || []), resolved.generated_at, finished, rawRows.length, accountsOk, accountsFailed, postsSeen, postsKept, meta.quota?.day_left ?? resolved.quota?.day_left ?? null, pending.length ? 'partial' : status, JSON.stringify({ dropped, pending: pending.length }), resolved.slot, JSON.stringify(resolved.slots || (resolved.slot ? [resolved.slot] : [])),
    );
  });

  if (dataDir && (appliedRenames.length || filledNames > 0)) {
    exportCsv(db, dataDir);
    for (const rename of appliedRenames) addNotice(dataDir, { level: 'warn', code: 'renamed', text: `@${rename.from} 已改名为 @${rename.to}` });
  }
  if (dataDir) {
    const feedDir = path.join(dataDir, 'feeds');
    fs.mkdirSync(feedDir, { recursive: true });
    fs.writeFileSync(path.join(feedDir, `${resolved.run_id}.json`), `${JSON.stringify(feed, null, 2)}\n`);
    if (pending.length) {
      const follow = {
        schema: 'x-plan/v1',
        run_id: `${resolved.run_id}-roots`,
        source: 'A',
        lists: resolved.lists,
        generated_at: finished,
        action: 'run',
        reason: 'conversation-roots',
        calls: [],
        accounts: [],
        skipped_accounts: [],
      };
      const ids = [...new Set(pending.map(tweet => tweet.conversation_id).filter(Boolean))].slice(0, 25);
      if (ids.length) follow.calls.push({ seq: 1, call: 'get_posts_by_ids', save_as: '01.json', purpose: 'conversation_roots', args: { ids, tweet_fields: ['created_at', 'author_id', 'conversation_id', 'referenced_tweets', 'public_metrics', 'in_reply_to_user_id'] } });
      fs.mkdirSync(path.join(dataDir, 'plans'), { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'plans', `${follow.run_id}.json`), `${JSON.stringify(follow, null, 2)}\n`);
      fs.writeFileSync(path.join(dataDir, 'feeds', `${resolved.run_id}.pending.json`), `${JSON.stringify(pending, null, 2)}\n`);
    }
    if (meta.quota) fs.writeFileSync(path.join(dataDir, 'quota.json'), `${JSON.stringify({ ...meta.quota, updated_at: finished }, null, 2)}\n`);
  }
  rebuildReports(db, new Date(finished));
  return { runId: resolved.run_id, status: pending.length ? 'partial' : status, dropped, accountsOk, accountsFailed, postsSeen, postsKept, pending: pending.length, feed };
}

export { shanghaiStamp };
