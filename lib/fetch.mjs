// 按 plans/<run_id>.json 调用本机只读 twitter CLI，将公开响应写入 raw/<run_id>/。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { mapPostsResult, mapTweetItem, mapUserResult, parseCliJson } from '../adapters/b-twitter-cli.mjs';

const execFileAsync = promisify(execFile);
export const READONLY_SUBCOMMANDS = new Set(['user', 'user-posts', 'tweet', 'search']);

async function defaultRunner(bin, args) {
  if (!READONLY_SUBCOMMANDS.has(args[0])) throw new Error(`拒绝执行非只读命令：${args[0]}`);
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      encoding: 'utf8',
      timeout: 45000,
      maxBuffer: 10 * 1024 * 1024,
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
  onProgress,
} = {}) {
  if (!plan || plan.action !== 'run') {
    return { runId: plan?.run_id || null, skipped: true, reason: plan?.reason || 'not-run', calls: 0 };
  }
  const rawDir = path.join(dataDir, 'raw', plan.run_id);
  fs.mkdirSync(rawDir, { recursive: true });
  const gapMs = intervalMs ?? Math.max(0, Number(plan.limits?.interval_seconds ?? 3) * 1000);
  let cliCalls = 0;
  const invoke = async (args) => {
    if (!READONLY_SUBCOMMANDS.has(args[0])) throw new Error(`拒绝执行非只读命令：${args[0]}`);
    if (cliCalls > 0 && gapMs > 0) await sleep(gapMs);
    cliCalls += 1;
    const res = await runner(twitterBin, args);
    return { ...res, parsed: parseCliJson(res.stdout) };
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
  handles = [],
  twitterBin = 'twitter',
  intervalMs = 3000,
  runner = defaultRunner,
  sleep = defaultSleep,
  onProgress,
} = {}) {
  const checkedAt = new Date().toISOString();
  const update = db.prepare(`UPDATE watchlist SET search_visible=?, search_checked_at=? WHERE handle=?`);
  const results = [];
  let calls = 0;
  for (const handle of handles) {
    if (calls > 0 && intervalMs > 0) await sleep(intervalMs);
    calls += 1;
    onProgress?.(`抽检搜索可见性 @${handle}`);
    const args = ['search', '--from', handle, '-t', 'latest', '-n', '1', '--json'];
    if (!READONLY_SUBCOMMANDS.has(args[0])) throw new Error(`拒绝执行非只读命令：${args[0]}`);
    const res = await runner(twitterBin, args);
    const parsed = parseCliJson(res.stdout);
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
