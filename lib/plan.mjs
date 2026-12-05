// 本轮要抓哪些。外部工具按这份文件去读公开数据，程序自己不发请求。
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { normalizeHandle } from './handle.mjs';
import { FROZEN_STATUSES } from './team-accounts.mjs';

export const LIMITS = {
  dayCap: 300,
  minuteCap: 20,
  reserve: 100,
  intervalSeconds: 3,
  maxPages: 4,
  pageSize: 25,
  refreshDays: 8,
  initialDays: 30,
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

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function normalizeScheduleSlots(input, { min = 0, max = 8, label = '定时时段' } = {}) {
  const raw = Array.isArray(input)
    ? input
    : String(input || '').split(/[,，、;\s]+/).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const m = TIME_RE.exec(String(item || '').trim());
    if (!m) throw new Error(`${label}格式不对（需 HH:MM，如 09:30）：${item}`);
    const hh = String(Number(m[1])).padStart(2, '0');
    const mm = m[2];
    const norm = `${hh}:${mm}`;
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  out.sort((a, b) => minutesOf(a) - minutesOf(b));
  if (out.length < min) throw new Error(`${label}至少需要保留 ${min} 个时段`);
  if (out.length > max) throw new Error(`${label}最多配置 ${max} 个时段（避免触发高频风控）`);
  return out;
}

export function readSyncSchedule(dataDir) {
  const defaults = {
    timezone: SCHEDULE.timezone,
    matrix: [...SCHEDULE.matrix],
    benchmark: [...SCHEDULE.benchmark],
    team: [],
    defaultMatrix: [...SCHEDULE.matrix],
    defaultBenchmark: [...SCHEDULE.benchmark],
    defaultTeam: [],
    isDefault: true,
    updatedAt: null,
  };
  if (!dataDir) return defaults;
  const file = path.join(dataDir, 'sync-schedule.json');
  if (!fs.existsSync(file)) return defaults;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const matrix = normalizeScheduleSlots(parsed.matrix ?? SCHEDULE.matrix, { min: 1, max: 8, label: '矩阵采集时段' });
    const benchmark = normalizeScheduleSlots(parsed.benchmark ?? SCHEDULE.benchmark, { min: 0, max: 4, label: '对标采集时段' });
    const team = normalizeScheduleSlots(parsed.team ?? [], { min: 0, max: 6, label: '团队采集时段' });
    const isDefault = JSON.stringify(matrix) === JSON.stringify(SCHEDULE.matrix)
      && JSON.stringify(benchmark) === JSON.stringify(SCHEDULE.benchmark)
      && team.length === 0;
    return {
      timezone: SCHEDULE.timezone,
      matrix,
      benchmark,
      team,
      defaultMatrix: [...SCHEDULE.matrix],
      defaultBenchmark: [...SCHEDULE.benchmark],
      defaultTeam: [],
      isDefault,
      updatedAt: parsed.updatedAt || null,
    };
  } catch {
    return defaults;
  }
}

export function writeSyncSchedule(dataDir, input = {}) {
  const prev = readSyncSchedule(dataDir);
  const matrix = normalizeScheduleSlots(input.matrix, { min: 1, max: 8, label: '矩阵采集时段' });
  const benchmark = normalizeScheduleSlots(input.benchmark ?? prev.benchmark ?? [], { min: 0, max: 4, label: '对标采集时段' });
  const team = normalizeScheduleSlots(input.team !== undefined ? input.team : (prev.team ?? []), { min: 0, max: 6, label: '团队采集时段' });
  const now = new Date().toISOString();
  const payload = {
    timezone: SCHEDULE.timezone,
    matrix,
    benchmark,
    team,
    updatedAt: now,
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'sync-schedule.json'), `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return readSyncSchedule(dataDir);
}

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
  const minCreatedAt = monthStart && monthStart < recent ? monthStart : recent;
  const handleSet = new Set(handles.map(h => String(h).toLowerCase()));
  // 走 posts_created_kind 索引，避免几百号场景下把全历史旧帖全部扫进内存或超 SQLite 变量上限
  const rows = db.prepare(`SELECT post_id, handle, created_at FROM posts WHERE created_at >= ? AND kind IN ('original','quote','self_reply')`).all(minCreatedAt);
  return rows.filter(row => {
    if (!row.created_at || !handleSet.has(String(row.handle || '').toLowerCase())) return false;
    if (row.created_at >= recent) return true;
    return monthStart && row.created_at >= monthStart && row.created_at < monthEnd;
  });
}

function markInvalid(db, row, now) {
  db.prepare(`UPDATE watchlist SET status='invalid_handle', status_detail='格式不对', status_since=?, updated_at=?, updated_by='plan' WHERE handle=?`).run(now.toISOString(), now.toISOString(), row.handle);
}

function coveredSlots(db) {
  const rows = db.prepare(`SELECT slot, slots FROM runs WHERE status IN ('ok','partial')`).all();
  const done = new Set();
  for (const row of rows) {
    if (row.slot) done.add(row.slot);
    if (!row.slots) continue;
    try { JSON.parse(row.slots).forEach(id => done.add(id)); } catch { /* 坏记录跳过 */ }
  }
  return done;
}

export function dueWork(db, now, schedule = SCHEDULE) {
  const sched = schedule && Array.isArray(schedule.matrix) ? schedule : SCHEDULE;
  const day = shanghaiDate(now);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const pick = (type) => Number(parts.find(item => item.type === type).value);
  const mins = pick('hour') * 60 + pick('minute');
  const slots = [
    ...(sched.matrix || []).map(label => ({ list: 'matrix', id: `${day}#matrix-${label}`, start: minutesOf(label) })),
    ...(sched.benchmark || []).map(label => ({ list: 'benchmark', id: `${day}#benchmark-${label}`, start: minutesOf(label) })),
    ...(sched.team || []).map(label => ({ list: 'team', id: `${day}#team-${label}`, start: minutesOf(label) })),
  ];
  const done = coveredSlots(db);
  const open = slots.filter(slot => mins >= slot.start && !done.has(slot.id));
  const lists = [];
  if (open.some(slot => slot.list === 'matrix')) lists.push('matrix');
  if (open.some(slot => slot.list === 'benchmark')) lists.push('benchmark');
  if (open.some(slot => slot.list === 'team')) lists.push('team');
  return { lists, slots: open.map(slot => slot.id) };
}

function fitsQuota(spent, extra, dayLeft) {
  if (dayLeft == null) return true;
  return dayLeft - (spent + extra) >= LIMITS.reserve;
}

function lruCompare(a, b) {
  const ta = a.last_ok_at ? Date.parse(a.last_ok_at) : -1;
  const tb = b.last_ok_at ? Date.parse(b.last_ok_at) : -1;
  if (ta !== tb) return ta - tb;
  return a.handle.toLowerCase().localeCompare(b.handle.toLowerCase());
}

export function buildPlan({ db, now = new Date(), list, dayLeft = null, minuteLeft = null, force = false, schedule = SCHEDULE, teamConfig = null } = {}) {
  const sched = schedule && Array.isArray(schedule.matrix) ? schedule : SCHEDULE;
  const manual = Boolean(list);
  const due = manual ? { lists: [list], slots: [`${shanghaiDate(now)}#${list}-manual`] } : dueWork(db, now, sched);
  const isTeamRun = due.lists.length === 1 && due.lists[0] === 'team';
  const teamDayCap = Math.max(50, Number(teamConfig?.teamDayCap) || 600);
  const frozenCheckDays = Math.max(1, Number(teamConfig?.frozenCheckDays) || 7);
  const base = {
    schema: 'x-plan/v1',
    run_id: runStamp(now, due.lists.join('-') || 'none'),
    source: 'A',
    lists: [...due.lists],
    generated_at: now.toISOString(),
    slot: due.slots[0] || null,
    slots: [...due.slots],
    deferred: [],
    deferred_handles: [],
    action: 'run',
    reason: null,
    limits: {
      day_cap: isTeamRun ? teamDayCap : LIMITS.dayCap,
      minute_cap: LIMITS.minuteCap,
      reserve: LIMITS.reserve,
      interval_seconds: LIMITS.intervalSeconds,
      max_pages: LIMITS.maxPages,
      page_size: LIMITS.pageSize,
    },
    schedule: { timezone: sched.timezone || SCHEDULE.timezone, matrix: [...(sched.matrix || [])], benchmark: [...(sched.benchmark || [])] },
    quota: { day_left: dayLeft, minute_left: minuteLeft, estimated_calls: 0 },
    accounts: [],
    skipped_accounts: [],
    calls: [],
    output: null,
  };
  if (!due.lists.length) return { ...base, action: 'skip', reason: 'not-due' };
  if (manual && !force) {
    const existing = db.prepare(`SELECT run_id, status FROM runs WHERE slot=? AND status IN ('ok','partial','skipped') ORDER BY started_at DESC LIMIT 1`).get(base.slot);
    if (existing) return { ...base, run_id: existing.run_id, action: 'skip', reason: 'already-ran', calls: [] };
  }

  const skipped = [];
  const deferredHandles = [];
  const grouped = {};
  const frozenCutoffMs = now.getTime() - frozenCheckDays * 864e5;
  for (const name of due.lists) {
    const rows = db.prepare(`SELECT * FROM watchlist WHERE enabled=1 AND list=? COLLATE NOCASE`).all(name);
    const usable = [];
    for (const row of rows) {
      if (!normalizeHandle(row.handle)) {
        skipped.push({ handle: row.handle, code: 'invalid_handle' });
        markInvalid(db, row, now);
        continue;
      }
      // 团队冻结号降频：优先按 status_since / last_ok_at 判断（避免编辑备注/标签刷新 updated_at 误推迟复查）
      if (name === 'team' && FROZEN_STATUSES.has(row.status)) {
        const refTime = row.status_since || row.last_ok_at || row.updated_at || '';
        const lastCheckMs = Date.parse(refTime);
        if (Number.isFinite(lastCheckMs) && lastCheckMs > frozenCutoffMs) {
          skipped.push({ handle: row.handle, code: 'frozen_cooldown' });
          continue;
        }
      }
      const posts = SKIP_POSTS.has(row.status) ? 'skip' : 'discover';
      usable.push({ ...row, posts, since_id: row.newest_id || null });
    }
    if (name === 'team') {
      // LRU 轮转：使用与 estimateOf 完全一致的真实成本（含 refreshPosts 与 get_users_by_id），避免分批后反被 fitsQuota 拒掉
      usable.sort(lruCompare);
      const budget = dayLeft != null ? Math.min(teamDayCap, Math.max(0, dayLeft - LIMITS.reserve)) : teamDayCap;
      if (usable.length && budget > 0) {
        const allRefresh = refreshPosts(db, usable.filter(r => r.posts !== 'skip').map(r => r.handle), now);
        const refCountByHandle = new Map();
        for (const p of allRefresh) refCountByHandle.set(p.handle, (refCountByHandle.get(p.handle) || 0) + 1);
        const batch = [];
        let accRefresh = 0;
        let accDiscover = 0;
        let accLookup = 0;
        for (const row of usable) {
          const nextCount = batch.length + 1;
          const nextDiscover = accDiscover + (row.posts === 'skip' ? 0 : (row.backfill_until_id ? LIMITS.firstRunPages + 1 : (row.since_id ? 1 : LIMITS.firstRunPages)));
          const nextRefresh = accRefresh + (refCountByHandle.get(row.handle) || 0);
          const nextLookup = accLookup + (row.status === 'not_found' && row.user_id ? 1 : 0);
          const totalEst = Math.ceil(nextCount / LIMITS.pageSize)
            + nextDiscover
            + (nextRefresh ? Math.ceil(nextRefresh / LIMITS.pageSize) : 0)
            + (nextLookup ? Math.ceil(nextLookup / LIMITS.pageSize) : 0);
          if (totalEst > budget) {
            deferredHandles.push(row.handle);
            continue;
          }
          batch.push(row);
          accDiscover = nextDiscover;
          accRefresh = nextRefresh;
          accLookup = nextLookup;
        }
        grouped[name] = batch;
      } else {
        grouped[name] = usable;
      }
    } else {
      grouped[name] = usable;
    }
  }
  const estimateOf = (rows) => {
    const posts = refreshPosts(db, rows.filter(row => row.posts !== 'skip').map(row => row.handle), now);
    const refreshByHandle = new Map();
    for (const post of posts) refreshByHandle.set(post.handle, (refreshByHandle.get(post.handle) || 0) + 1);
    const lookupCount = rows.filter(row => row.status === 'not_found' && row.user_id).length;
    return estimateCalls(rows.map(row => ({ ...row, refreshCount: refreshByHandle.get(row.handle) || 0 }))) + (lookupCount ? Math.ceil(lookupCount / LIMITS.pageSize) : 0);
  };
  const included = [];
  const deferred = [];
  let spent = 0;
  for (const name of due.lists) {
    const extra = estimateOf(grouped[name] || []);
    if (!fitsQuota(spent, extra, dayLeft)) {
      if (!included.length) return { ...base, action: 'skip', reason: 'skipped:quota', quota: { ...base.quota, estimated_calls: extra, day_left: dayLeft }, calls: [] };
      deferred.push(name);
      continue;
    }
    included.push(name);
    spent += extra;
  }
  const usable = included.flatMap(name => grouped[name] || []);
  base.lists = included;
  base.deferred = deferred;
  base.deferred_handles = deferredHandles;
  base.slots = due.slots.filter(id => !deferred.some(name => id.includes(`${name}-`) || id.endsWith(`#${name}-manual`)));
  base.slot = base.slots[0] || null;
  base.run_id = runStamp(now, included.join('-') || 'none');
  if (deferred.length) base.reason = 'benchmark-deferred';
  else if (deferredHandles.length) base.reason = 'team-lru-batched';
  const refresh = refreshPosts(db, usable.filter(row => row.posts !== 'skip').map(row => row.handle), now);
  const refreshByHandle = new Map();
  for (const post of refresh) refreshByHandle.set(post.handle, (refreshByHandle.get(post.handle) || 0) + 1);
  base.quota.estimated_calls = spent;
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
    start_time: row.since_id ? null : new Date(now.getTime() - LIMITS.initialDays * 864e5).toISOString(),
  }));
  if (!usable.length) return { ...base, action: 'skip', reason: 'no-accounts' };
  if (minuteLeft != null && minuteLeft < Math.min(spent || 1, LIMITS.minuteCap)) {
    const next = new Date(now);
    next.setUTCSeconds(0, 0);
    next.setUTCMinutes(next.getUTCMinutes() + 1);
    base.action = 'wait';
    base.reason = base.reason || 'minute-quota';
    base.not_before = next.toISOString();
  }

  const calls = [];
  const push = (call, args, extra = {}) => {
    const seq = calls.length + 1;
    calls.push({ seq, call, save_as: `${String(seq).padStart(2, '0')}.json`, args, ...extra });
  };
  for (const name of included) {
    const rows = [...(grouped[name] || [])].sort((a, b) => a.handle.toLowerCase().localeCompare(b.handle.toLowerCase()));
    for (const group of chunks(rows, LIMITS.pageSize)) {
      push('get_users_by_usernames', { usernames: group.map(row => row.handle), user_fields: USER_FIELDS }, { list: name });
    }
    for (const row of rows) {
      if (row.posts === 'skip') continue;
      const discover = {
        username: row.handle,
        id: row.user_id || null,
        id_from: row.user_id ? null : 'get_users_by_usernames',
        exclude: ['retweets'],
        since_id: row.backfill_until_id ? null : row.since_id,
        until_id: row.backfill_until_id || null,
        start_time: row.since_id && !row.backfill_until_id ? null : new Date(now.getTime() - LIMITS.initialDays * 864e5).toISOString(),
        max_results: LIMITS.pageSize,
        max_pages: LIMITS.maxPages,
        tweet_fields: TWEET_FIELDS,
      };
      push('get_users_posts', discover, { handle: row.handle, list: name });
      if (row.backfill_until_id && row.since_id) {
        push('get_users_posts', { ...discover, since_id: row.since_id, until_id: null, start_time: null }, { handle: row.handle, list: name, purpose: 'newer' });
      }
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
