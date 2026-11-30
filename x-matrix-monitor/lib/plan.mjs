// 本轮要抓哪些。外部工具按这份文件去读公开数据，程序自己不发请求。
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { normalizeHandle } from './handle.mjs';

export const LIMITS = {
  dayCap: 300,
  minuteCap: 20,
  reserve: 100,
  intervalSeconds: 3,
  maxPages: 4,
  pageSize: 25,
  refreshDays: 8,
  firstRunPages: 3,
};

const TWEET_FIELDS = ['created_at', 'public_metrics', 'referenced_tweets', 'conversation_id', 'in_reply_to_user_id', 'author_id'];
const USER_FIELDS = ['public_metrics', 'protected'];
const SKIP_POSTS = new Set(['suspended', 'dead', 'protected', 'invalid_handle', 'not_found', 'removed']);

export const SCHEDULE = {
  timezone: 'Asia/Shanghai',
  matrix: ['09:30', '21:30'],
  benchmark: ['10:00'],
};

export function runStamp(now, list) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${stamp}-${list}`;
}

function minutesOf(label) {
  const [hour, minute] = label.split(':').map(Number);
  return hour * 60 + minute;
}

export function activeSlot(now) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const pick = (type) => Number(parts.find(item => item.type === type).value);
  const mins = pick('hour') * 60 + pick('minute');
  const slots = [
    ...SCHEDULE.matrix.map(label => ({ list: 'matrix', label, start: minutesOf(label) })),
    ...SCHEDULE.benchmark.map(label => ({ list: 'benchmark', label, start: minutesOf(label) })),
  ].sort((a, b) => a.start - b.start);
  let chosen = null;
  for (const slot of slots) if (mins >= slot.start && mins < slot.start + 45) chosen = slot;
  if (!chosen) return null;
  return { list: chosen.list, id: `${shanghaiDate(now)}#${chosen.list}-${chosen.label}` };
}

function chunks(list, size) {
  const out = [];
  for (let index = 0; index < list.length; index += size) out.push(list.slice(index, index + size));
  return out;
}

export function estimateCalls(accounts) {
  const users = accounts.length ? Math.ceil(accounts.length / LIMITS.pageSize) : 0;
  const discover = accounts.reduce((sum, account) => {
    if (account.posts === 'skip') return sum;
    if (account.backfill_until_id) return sum + LIMITS.firstRunPages + 1;
    if (account.since_id) return sum + 1;
    return sum + LIMITS.firstRunPages;
  }, 0);
  const refresh = accounts.reduce((sum, account) => sum + (account.refreshCount || 0), 0);
  return users + discover + (refresh ? Math.ceil(refresh / LIMITS.pageSize) : 0);
}

function refreshPosts(db, handles, now) {
  if (!handles.length) return [];
  const marks = handles.map(() => '?').join(',');
  const rows = db.prepare(`SELECT post_id, handle, created_at FROM posts WHERE handle IN (${marks}) AND kind IN ('original','quote','self_reply')`).all(...handles);
  const recent = new Date(now.getTime() - LIMITS.refreshDays * 864e5).toISOString();
  const day = shanghaiDate(now);
  let monthStart = null;
  let monthEnd = null;
  if (day?.endsWith('-01')) {
    const [year, month] = day.split('-').map(Number);
    const prev = new Date(Date.UTC(year, month - 2, 1));
    monthStart = prev.toISOString();
    monthEnd = new Date(Date.UTC(year, month - 1, 1)).toISOString();
  }
  return rows.filter(row => {
    if (!row.created_at) return false;
    if (row.created_at >= recent) return true;
    return monthStart && row.created_at >= monthStart && row.created_at < monthEnd;
  });
}

function markInvalid(db, row, now) {
  db.prepare(`UPDATE watchlist SET status='invalid_handle', status_detail='格式不对', status_since=?, updated_at=?, updated_by='plan' WHERE handle=?`).run(now.toISOString(), now.toISOString(), row.handle);
}

export function buildPlan({ db, now = new Date(), list, dayLeft = null, minuteLeft = null, force = false } = {}) {
  const slotInfo = list ? { list, id: `${shanghaiDate(now)}#${list}-manual` } : activeSlot(now);
  const chosen = slotInfo?.list || null;
  const base = {
    schema: 'x-plan/v1',
    run_id: runStamp(now, chosen || 'none'),
    source: 'A',
    lists: chosen ? [chosen] : [],
    generated_at: now.toISOString(),
    slot: slotInfo?.id || null,
    action: 'run',
    reason: null,
    limits: {
      day_cap: LIMITS.dayCap,
      minute_cap: LIMITS.minuteCap,
      reserve: LIMITS.reserve,
      interval_seconds: LIMITS.intervalSeconds,
      max_pages: LIMITS.maxPages,
      page_size: LIMITS.pageSize,
    },
    schedule: SCHEDULE,
    quota: { day_left: dayLeft, minute_left: minuteLeft, estimated_calls: 0 },
    accounts: [],
    skipped_accounts: [],
    calls: [],
    output: null,
  };
  if (!chosen) return { ...base, action: 'skip', reason: 'not-due' };
  const existing = db.prepare(`SELECT run_id, status FROM runs WHERE slot=? AND status IN ('ok','partial','skipped') ORDER BY started_at DESC LIMIT 1`).get(base.slot);
  if (existing && !force) return { ...base, run_id: existing.run_id, action: 'skip', reason: 'already-ran', calls: [] };

  const rows = db.prepare(`SELECT * FROM watchlist WHERE enabled=1 AND list=? COLLATE NOCASE`).all(chosen);
  const skipped = [];
  const usable = [];
  for (const row of rows) {
    if (!normalizeHandle(row.handle)) {
      skipped.push({ handle: row.handle, code: 'invalid_handle' });
      markInvalid(db, row, now);
      continue;
    }
    const posts = SKIP_POSTS.has(row.status) ? 'skip' : 'discover';
    usable.push({ ...row, posts, since_id: row.newest_id || null });
  }
  const refresh = refreshPosts(db, usable.filter(row => row.posts !== 'skip').map(row => row.handle), now);
  const refreshByHandle = new Map();
  for (const post of refresh) refreshByHandle.set(post.handle, (refreshByHandle.get(post.handle) || 0) + 1);
  const lookupCount = usable.filter(row => row.status === 'not_found' && row.user_id).length;
  const estimated = estimateCalls(usable.map(row => ({ ...row, refreshCount: refreshByHandle.get(row.handle) || 0 }))) + (lookupCount ? Math.ceil(lookupCount / LIMITS.pageSize) : 0);
  base.quota.estimated_calls = estimated;
  base.skipped_accounts = skipped;
  base.accounts = usable.map(row => ({
    handle: row.handle,
    user_id: row.user_id || null,
    list: row.list,
    group: row.group || '',
    display_name: row.display_name || '',
    posts: row.posts,
    since_id: row.since_id,
    backfill_until_id: row.backfill_until_id || null,
    start_time: row.since_id ? null : new Date(now.getTime() - LIMITS.refreshDays * 864e5).toISOString(),
  }));
  if (!usable.length) return { ...base, action: 'skip', reason: 'no-accounts' };
  if (dayLeft != null && dayLeft - estimated < LIMITS.reserve) {
    return { ...base, action: 'skip', reason: 'skipped:quota', calls: [] };
  }
  if (minuteLeft != null && minuteLeft < Math.min(estimated, LIMITS.minuteCap)) {
    const next = new Date(now);
    next.setUTCSeconds(0, 0);
    next.setUTCMinutes(next.getUTCMinutes() + 1);
    base.action = 'wait';
    base.reason = 'minute-quota';
    base.not_before = next.toISOString();
  }

  const calls = [];
  const push = (call, args, extra = {}) => {
    const seq = calls.length + 1;
    calls.push({ seq, call, save_as: `${String(seq).padStart(2, '0')}.json`, args, ...extra });
  };
  for (const group of chunks(usable, LIMITS.pageSize)) {
    push('get_users_by_usernames', { usernames: group.map(row => row.handle), user_fields: USER_FIELDS });
  }
  for (const row of [...usable].sort((a, b) => a.handle.toLowerCase().localeCompare(b.handle.toLowerCase()))) {
    if (row.posts === 'skip') continue;
    const discover = {
      username: row.handle,
      id: row.user_id || null,
      id_from: row.user_id ? null : 'get_users_by_usernames',
      exclude: ['retweets'],
      since_id: row.backfill_until_id ? null : row.since_id,
      until_id: row.backfill_until_id || null,
      start_time: row.since_id && !row.backfill_until_id ? null : new Date(now.getTime() - LIMITS.refreshDays * 864e5).toISOString(),
      max_results: LIMITS.pageSize,
      max_pages: LIMITS.maxPages,
      tweet_fields: TWEET_FIELDS,
    };
    push('get_users_posts', discover, { handle: row.handle });
    if (row.backfill_until_id && row.since_id) {
      push('get_users_posts', { ...discover, since_id: row.since_id, until_id: null, start_time: null }, { handle: row.handle, purpose: 'newer' });
    }
  }
  for (const ids of chunks(refresh.map(row => row.post_id), LIMITS.pageSize)) {
    push('get_posts_by_ids', { ids, tweet_fields: TWEET_FIELDS });
  }
  const renameIds = usable.filter(row => row.status === 'not_found' && row.user_id).map(row => String(row.user_id));
  for (const ids of chunks(renameIds, LIMITS.pageSize)) {
    push('get_users_by_id', { ids, user_fields: USER_FIELDS }, { purpose: 'rename' });
  }
  return {
    ...base,
    calls,
    output: {
      raw_dir: `raw/${base.run_id}`,
      interval_seconds: LIMITS.intervalSeconds,
      pages: '第一页写入 save_as。还有下一页时写同名的 -2.json、-3.json、-4.json，最多 4 页。',
    },
  };
}

export function writePlan(dataDir, plan) {
  const dir = path.join(dataDir, 'plans');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${plan.run_id}.json`);
  const body = `${JSON.stringify(plan, null, 2)}\n`;
  fs.writeFileSync(file, body);
  fs.writeFileSync(path.join(dir, 'latest.json'), body);
  return file;
}

export function readPlan(dataDir, runId) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'plans', `${runId}.json`), 'utf8'));
}

export function recordSkip(db, plan) {
  if (plan.action === 'run' || plan.action === 'wait') return;
  const existing = db.prepare('SELECT run_id FROM runs WHERE run_id=?').get(plan.run_id);
  if (existing) return;
  db.prepare(`INSERT INTO runs (run_id, source, lists, started_at, finished_at, calls, accounts_ok, accounts_failed, posts_seen, posts_kept, quota_day_left, status, note, slot)
    VALUES (?, 'A', ?, ?, ?, 0, 0, 0, 0, 0, ?, 'skipped', ?, ?)`).run(
    plan.run_id,
    JSON.stringify(plan.lists || []),
    plan.generated_at,
    plan.generated_at,
    plan.quota?.day_left ?? null,
    plan.reason || '',
    plan.slot,
  );
}
