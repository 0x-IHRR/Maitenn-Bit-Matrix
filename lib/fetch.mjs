// 按 plans/<run_id>.json 调用本机只读 twitter CLI，将公开响应写入 raw/<run_id>/。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { mapPostsResult, mapTweetItem, mapUserResult, parseCliJson } from '../adapters/b-twitter-cli.mjs';
import { createObserverSelector } from './observer-pool.mjs';

const execFileAsync = promisify(execFile);
export const READONLY_SUBCOMMANDS = new Set(['user', 'user-posts', 'tweet', 'search']);

async function defaultRunner(bin, args, opts = {}) {
  if (!READONLY_SUBCOMMANDS.has(args[0])) throw new Error(`拒绝执行非只读命令：${args[0]}`);
  const env = opts?.env ? { ...process.env, ...opts.env } : process.env;
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      encoding: 'utf8',
      timeout: 45000,
      maxBuffer: 10 * 1024 * 1024,
      env,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || error.message || ''),
    };
  }
}

async function runWithObserver({ twitterBin, args, runner, observerSelector }) {
  if (!READONLY_SUBCOMMANDS.has(args[0])) throw new Error(`拒绝执行非只读命令：${args[0]}`);
  if (!observerSelector?.isActive) {
    const res = await runner(twitterBin, args);
    return { ...res, parsed: parseCliJson(res.stdout), observerId: null };
  }
  const tried = new Set();
  let lastRes = null;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const picked = observerSelector.pick(tried);
    if (!picked) {
      if (lastRes) return lastRes;
      return {
        code: 1,
        stdout: '',
        stderr: '所有启用的观察号均处于冷却或会话过期状态，请稍候或在系统页检查观察号池',
        parsed: null,
        observerId: null,
      };
    }
    tried.add(picked.id);
    const res = await runner(twitterBin, args, { env: picked.env });
    const parsed = parseCliJson(res.stdout);
    const errText = parsed?.ok === false
      ? String(parsed?.error?.message || parsed?.error?.code || res.stderr || '')
      : (res.code !== 0 ? String(res.stderr || res.stdout || '') : '');
    const failed = res.code !== 0 || (parsed && parsed.ok === false);
    if (!failed) {
      observerSelector.reportSuccess(picked.id);
      return { ...res, parsed, observerId: picked.id };
    }
    const report = observerSelector.reportError(picked.id, errText);
    lastRes = { ...res, parsed, observerId: picked.id };
    if (!report.shouldRetry) {
      return lastRes;
    }
  }
  return lastRes;
}

const defaultSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function postsFetchLimit(args = {}) {
  const size = Number(args.max_results) || 25;
  if (args.since_id && !args.until_id) return Math.min(size, 30);
  return 60;
}

export async function fetchPlan({
  dataDir,
  plan,
  twitterBin = 'twitter',
  intervalMs,
  runner = defaultRunner,
  sleep = defaultSleep,
  observerSelector,
  onProgress,
} = {}) {
  if (!plan || plan.action !== 'run') {
    return { runId: plan?.run_id || null, skipped: true, reason: plan?.reason || 'not-run', calls: 0 };
  }
  const rawDir = path.join(dataDir, 'raw', plan.run_id);
  fs.mkdirSync(rawDir, { recursive: true });
  const gapMs = intervalMs ?? Math.max(0, Number(plan.limits?.interval_seconds ?? 3) * 1000);
  const selector = observerSelector !== undefined ? observerSelector : createObserverSelector(dataDir);
  let cliCalls = 0;
  const invoke = async (args) => {
    if (!READONLY_SUBCOMMANDS.has(args[0])) throw new Error(`拒绝执行非只读命令：${args[0]}`);
    if (cliCalls > 0 && gapMs > 0) await sleep(gapMs);
    cliCalls += 1;
    return runWithObserver({ twitterBin, args, runner, observerSelector: selector });
  };

  const skipHandles = new Set();
  const seenTweets = new Map();
  const fetchedAt = new Date().toISOString();

  for (const call of plan.calls || []) {
    const outFile = path.join(rawDir, call.save_as);
    if (call.call === 'get_users_by_usernames') {
      const data = [];
      const errors = [];
      for (const handle of call.args?.usernames || []) {
        onProgress?.(`读取账号 @${handle}`);
        const res = await invoke(['user', handle, '--json']);
        const mapped = mapUserResult(handle, res.parsed, res.stderr.trim());
        if (mapped.user) data.push(mapped.user);
        if (mapped.error) errors.push(mapped.error);
        if (['not_found', 'suspended', 'protected'].includes(mapped.status)) skipHandles.add(handle.toLowerCase());
      }
      const body = errors.length ? { data, errors } : { data };
      fs.writeFileSync(outFile, `${JSON.stringify(body, null, 2)}\n`);
    } else if (call.call === 'get_users_posts') {
      const handle = call.handle || call.args?.username;
      if (!handle || skipHandles.has(handle.toLowerCase())) {
        fs.writeFileSync(outFile, `${JSON.stringify({ data: [] }, null, 2)}\n`);
        continue;
      }
      const limit = postsFetchLimit(call.args);
      onProgress?.(`读取帖子 @${handle}（最多 ${limit} 条）`);
      const res = await invoke(['user-posts', handle, '-n', String(limit), '--json']);
      if (res.parsed?.ok && Array.isArray(res.parsed.data)) {
        for (const rawTweet of res.parsed.data) {
          const item = mapTweetItem(rawTweet);
          if (item?.id) seenTweets.set(item.id, item);
        }
      }
      const body = mapPostsResult(res.parsed, {
        sinceId: call.args?.since_id || null,
        untilId: call.args?.until_id || null,
        startTime: call.args?.start_time || null,
      }, res.stderr.trim());
      fs.writeFileSync(outFile, `${JSON.stringify(body, null, 2)}\n`);
    } else if (call.call === 'get_posts_by_ids') {
      const data = [];
      const errors = [];
      for (const id of call.args?.ids || []) {
        const key = String(id);
        if (seenTweets.has(key)) {
          data.push(seenTweets.get(key));
          continue;
        }
        onProgress?.(`刷新帖子 ${key}`);
        const res = await invoke(['tweet', key, '-n', '1', '--json']);
        if (res.parsed?.ok && Array.isArray(res.parsed.data)) {
          const hit = res.parsed.data.find(item => String(item?.id) === key) || res.parsed.data[0];
          const mapped = mapTweetItem(hit);
          if (mapped) data.push(mapped);
          else errors.push({ title: 'Not Found Error', resource_id: key, detail: '未找到主帖' });
        } else {
          errors.push({ title: 'Error', resource_id: key, detail: String(res.parsed?.error?.message || res.stderr.trim() || '刷新失败') });
        }
      }
      const body = errors.length ? { data, errors } : { data };
      fs.writeFileSync(outFile, `${JSON.stringify(body, null, 2)}\n`);
    } else if (call.call === 'get_users_by_id') {
      fs.writeFileSync(outFile, `${JSON.stringify({ data: [], errors: [{ title: 'Unsupported', detail: 'twitter CLI 不支持按数字编号查账号' }] }, null, 2)}\n`);
    }
  }

  fs.writeFileSync(path.join(rawDir, '_meta.json'), `${JSON.stringify({
    fetched_at: fetchedAt,
    fetcher: 'twitter-cli',
    cli_calls: cliCalls,
  }, null, 2)}\n`);

  return { runId: plan.run_id, skipped: false, rawDir, calls: cliCalls, fetchedAt };
}

export async function checkSearchVisibility({
  db,
  dataDir,
  handles = [],
  twitterBin = 'twitter',
  intervalMs = 3000,
  runner = defaultRunner,
  sleep = defaultSleep,
  observerSelector,
  onProgress,
} = {}) {
  const checkedAt = new Date().toISOString();
  const update = db.prepare(`UPDATE watchlist SET search_visible=?, search_checked_at=? WHERE handle=?`);
  const selector = observerSelector !== undefined ? observerSelector : createObserverSelector(dataDir);
  const results = [];
  let calls = 0;
  for (const handle of handles) {
    if (calls > 0 && intervalMs > 0) await sleep(intervalMs);
    calls += 1;
    onProgress?.(`抽检搜索可见性 @${handle}`);
    const args = ['search', '--from', handle, '-t', 'latest', '-n', '1', '--json'];
    const res = await runWithObserver({ twitterBin, args, runner, observerSelector: selector });
    const parsed = res.parsed;
    if (!parsed || parsed.ok !== true || !Array.isArray(parsed.data)) {
      results.push({ handle, visible: null, error: parsed?.error?.message || res.stderr.trim() || '查询失败' });
      continue;
    }
    const visible = parsed.data.length > 0 ? 1 : 0;
    update.run(visible, checkedAt, handle);
    results.push({ handle, visible: visible === 1, error: null });
  }
  return { checkedAt, calls, results };
}

// 单个账号异步只读探活（仅调用只读 twitter user，写回状态、昵称与初始粉丝快照）
export async function probeAccount({
  db,
  dataDir,
  handle,
  twitterBin = 'twitter',
  runner = defaultRunner,
  observerSelector,
  now = new Date(),
} = {}) {
  const row = db.prepare('SELECT handle, display_name, status FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
  if (!row || row.status === 'removed') return { ok: false, skipped: true, handle };
  const args = ['user', row.handle, '--json'];
  const at = now.toISOString();
  const selector = observerSelector !== undefined ? observerSelector : createObserverSelector(dataDir);
  const res = await runWithObserver({ twitterBin, args, runner, observerSelector: selector });
  const parsed = res.parsed;
  const mapped = mapUserResult(row.handle, parsed, res.stderr.trim() || `退出码 ${res.code}`);
  if (mapped.user) {
    const u = mapped.user;
    const status = mapped.status === 'protected' ? 'protected' : 'ok';
    const detail = status === 'protected' ? '该账号设置了仅粉丝可见，无法读取公开推文' : '';
    const followers = u.public_metrics?.followers_count;
    const avatarUrl = String(u.profile_image_url || '').trim();
    db.prepare(`UPDATE watchlist
      SET user_id=COALESCE(NULLIF(?, ''), user_id),
          display_name=CASE WHEN IFNULL(display_name, '')='' THEN ? ELSE display_name END,
          avatar_url=CASE WHEN ?<>'' THEN ? ELSE avatar_url END,
          status=?, status_detail=?, fail_streak=0, last_ok_at=?, updated_at=?, updated_by='probe'
      WHERE handle=?`).run(String(u.id || ''), String(u.name || '').slice(0, 40), avatarUrl, avatarUrl, status, detail, at, at, row.handle);
    if (typeof followers === 'number' && Number.isFinite(followers)) {
      db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status)
        VALUES (?, ?, 'A', ?, ?, ?)`).run(row.handle, `probe-${Date.now()}`, at, followers, status);
    }
    return { ok: true, handle: row.handle, status, followers: followers ?? null, displayName: u.name || '' };
  }
  const rawDetail = mapped.error?.detail || res.stderr.trim() || `退出码 ${res.code}`;
  let status = 'error';
  let detail = `检测失败：${rawDetail.slice(0, 140)}`;
  if (mapped.status === 'not_found') {
    status = 'not_found';
    detail = 'X 上查无此账号，请核对账号 ID 拼写（不含 @）';
  } else if (mapped.status === 'suspended') {
    status = 'suspended';
    detail = '该账号已被 X 官方封禁或冻结';
  } else if (/auth|cookie|login|401|403/i.test(rawDetail)) {
    status = 'error';
    detail = '采集通道未登录或会话已过期，请先到系统页检查 Twitter CLI 登录态';
  }
  db.prepare(`UPDATE watchlist SET status=?, status_detail=?, updated_at=?, updated_by='probe' WHERE handle=?`)
    .run(status, detail, at, row.handle);
  return { ok: false, handle: row.handle, status, detail };
}
