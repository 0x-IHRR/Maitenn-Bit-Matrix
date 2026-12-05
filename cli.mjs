// ensure-server：本机没在听就拉起页面；需要时再拉快速隧道。不打印密钥。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSafeDataDir, ensureLayout, resolveConfig } from './lib/config.mjs';
import { ensureAccessKey } from './lib/auth.mjs';
import { fetchAuthed } from './lib/client.mjs';
import { parseQuickTunnelUrl, quickTunnelArgs, readTunnel, writeTunnelFiles } from './lib/tunnel.mjs';
import { openDatabase } from './lib/db.mjs';
import { buildPlan, readPlan, readSyncSchedule, recordSkip, writePlan } from './lib/plan.mjs';
import { checkSearchVisibility, fetchPlan } from './lib/fetch.mjs';
import { ingestRun } from './lib/ingest.mjs';
import { dispatchAlerts, formatDailyDigest, readTelegramConfig, sendTelegramText, writeTelegramConfig } from './lib/notify.mjs';
import { dispatchDueRemindersToTelegram } from './lib/reminders.mjs';
import { loadDemo } from './lib/demo.mjs';
import { loadPagesDemo } from './lib/pages-demo.mjs';
import { loadReportsDemo } from './lib/reports-demo.mjs';
import { loadTeamDemo } from './lib/team-demo.mjs';
import { exportDramaSheet } from './lib/drama-sheet.mjs';
import { ingestLegacy } from './lib/legacy.mjs';
import { backupDatabase, restoreDatabase } from './lib/backup.mjs';
import { importSeed, seedIfNew, syncWatchlist } from './lib/watchlist.mjs';

function commandOf(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return '';
  if (process.platform === 'linux') {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`).toString('utf8').replaceAll('\0', ' '); }
    catch { return ''; }
  }
  const psBin = fs.existsSync('/bin/ps') ? '/bin/ps' : 'ps';
  try {
    return execFileSync(psBin, ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return ''; }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

function readPid(file) {
  try { return Number(fs.readFileSync(file, 'utf8')); }
  catch { return 0; }
}

function stopPid(file, marker) {
  const pid = readPid(file);
  if (!alive(pid)) {
    fs.rmSync(file, { force: true });
    return false;
  }
  if (!commandOf(pid).includes(marker)) return false;
  process.kill(pid, 'SIGTERM');
  return true;
}

async function probe(port, key) {
  try {
    const response = await fetchAuthed(`http://127.0.0.1:${port}/api/health`, key);
    if (response.status !== 200) return 'foreign';
    const body = await response.json();
    return body?.product === 'x-matrix-monitor' ? 'ours' : 'foreign';
  } catch {
    return 'down';
  }
}

function acquire(dataDir) {
  const file = path.join(dataDir, 'ensure.lock');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid));
      return () => { fs.closeSync(fd); fs.rmSync(file, { force: true }); };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const old = readPid(file);
      if (alive(old)) throw new Error('ensure-server 正在跑，请稍后再试');
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error('ensure-server 的锁没有拿到');
}

async function waitFor(fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  return false;
}

function spawnServer(cfg) {
  const child = spawn(process.execPath, [path.join(cfg.appRoot, 'server.mjs')], {
    cwd: cfg.appRoot,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, XM_DATA_DIR: cfg.dataDir, XM_PORT: String(cfg.port) },
  });
  child.unref();
}

function readLog(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch { return ''; }
}

async function captureTunnel(cfg, key, logFile) {
  const url = parseQuickTunnelUrl(readLog(logFile));
  if (!url) return false;
  const written = writeTunnelFiles(cfg.dataDir, { base: url, key });
  if (written.changed) console.log(`隧道基址已更新。完整链接在 ${written.publicPath}。请仅私下分享给授权成员，不要发到群里，也不要提交到仓库。`);
  else console.log('隧道基址未变。');
  return true;
}

async function ensureTunnel(cfg, key) {
  const pidFile = path.join(cfg.dataDir, 'tunnel.pid');
  const logFile = path.join(cfg.dataDir, 'cloudflared.log');
  const existing = readPid(pidFile);
  if (alive(existing) && commandOf(existing).includes(cfg.tunnelBin)) {
    const saved = readTunnel(cfg.dataDir);
    if (saved.base) {
      console.log('隧道还在，基址未改。');
      return;
    }
    const late = await waitFor(() => Promise.resolve(captureTunnel(cfg, key, logFile)), 20000);
    if (!late) {
      console.error('已有隧道进程，但没有解析到地址。');
      process.exitCode = 1;
    }
    return;
  }
  if (!commandExists(cfg.tunnelBin)) {
    console.error(`没有找到 cloudflared（${cfg.tunnelBin}）。页面已经在本机。装好单个二进制后再跑一次 ensure-server。`);
    process.exitCode = 1;
    return;
  }
  fs.writeFileSync(logFile, '', { mode: 0o600 });
  const logFd = fs.openSync(logFile, 'a', 0o600);
  const child = spawn(cfg.tunnelBin, quickTunnelArgs(cfg.port), {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
  fs.writeFileSync(pidFile, `${child.pid}\n`, { mode: 0o600 });
  const found = await waitFor(() => Promise.resolve(captureTunnel(cfg, key, logFile)), 20000);
  if (!found) {
    console.error('cloudflared 没有打出 trycloudflare 地址。页面仍在本机。日志在数据目录的 cloudflared.log。');
    process.exitCode = 1;
  }
}

function commandExists(bin) {
  if (bin.includes(path.sep)) return fs.existsSync(bin);
  const paths = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return paths.some(dir => fs.existsSync(path.join(dir, bin)));
}

export async function ensureServer({ tunnel = true, dataDir, port } = {}) {
  const cfg = resolveConfig({ dataDir, port });
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const release = acquire(cfg.dataDir);
  try {
    const key = ensureAccessKey(cfg.dataDir);
    const state = await probe(cfg.port, key);
    if (state === 'foreign') {
      console.error(`127.0.0.1:${cfg.port} 上已有别的程序，没有启动，也没有结束它。`);
      process.exitCode = 1;
      return;
    }
    if (state !== 'ours') {
      spawnServer(cfg);
      const up = await waitFor(async () => (await probe(cfg.port, key)) === 'ours', 8000);
      if (!up) {
        console.error('服务没有在时限内起来。');
        process.exitCode = 1;
        return;
      }
    }
    console.log(`本机页面：http://127.0.0.1:${cfg.port}/`);
    console.log(`密钥文件：${path.join(cfg.dataDir, 'access.key')}`);
    if (!tunnel) {
      console.log('未启动隧道。');
      return;
    }
    await ensureTunnel(cfg, key);
  } finally {
    release();
  }
}

export function stopServer(dataDir) {
  const cfg = resolveConfig({ dataDir });
  const serverStopped = stopPid(path.join(cfg.dataDir, 'server.pid'), 'server.mjs');
  const tunnelStopped = stopPid(path.join(cfg.dataDir, 'tunnel.pid'), cfg.tunnelBin);
  console.log(serverStopped || tunnelStopped ? '已发送停止信号。' : '没有在跑的服务或隧道。');
}

function parseArgs(argv) {
  const flags = {};
  const position = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) { position.push(token); continue; }
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) flags[key] = true;
    else { flags[key] = next; index += 1; }
  }
  return { flags, position };
}

function quotaNumber(value) {
  if (value == null || value === true) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function readQuota(dataDir) {
  try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'quota.json'), 'utf8')); }
  catch { return {}; }
}

function openConfigured(flags) {
  const cfg = resolveConfig({ dataDir: flags['data-dir'] });
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const dbPath = path.join(cfg.dataDir, 'monitor.db');
  const existed = fs.existsSync(dbPath);
  const db = openDatabase(dbPath);
  if (flags['no-seed'] !== true) seedIfNew(db, cfg.dataDir, existed);
  try { syncWatchlist(db, cfg.dataDir); } catch { /* 名单文件下一轮再对齐 */ }
  return { cfg, db };
}

export function runPlan(flags = {}) {
  const { cfg, db } = openConfigured(flags);
  try {
    const saved = readQuota(cfg.dataDir);
    const now = flags.at ? new Date(flags.at) : new Date();
    const plan = buildPlan({
      db,
      now,
      list: flags.list || null,
      dayLeft: quotaNumber(flags['day-left'] ?? saved.day_left),
      minuteLeft: quotaNumber(flags['minute-left'] ?? saved.minute_left),
      force: flags.force === true,
      schedule: readSyncSchedule(cfg.dataDir),
    });
    const file = writePlan(cfg.dataDir, plan);
    recordSkip(db, plan);
    console.log(`计划：${file}`);
    console.log(`动作：${plan.action}${plan.reason ? `（${plan.reason}）` : ''}`);
    console.log(`预计调用：${plan.quota.estimated_calls}，实际列出：${plan.calls.length}`);
    if (plan.skipped_accounts?.length) console.log(`请求前跳过：${plan.skipped_accounts.map(item => `${item.handle} ${item.code}`).join('，')}`);
    return plan;
  } finally { db.close(); }
}

export function runIngest(runId, flags = {}) {
  if (!runId) throw new Error('用法：node cli.mjs ingest <run_id>');
  const { cfg, db } = openConfigured(flags);
  try {
    const plan = readPlan(cfg.dataDir, runId);
    const result = ingestRun({ db, dataDir: cfg.dataDir, runId, plan, rawDir: flags.raw || path.join(cfg.dataDir, 'raw', runId) });
    console.log(`入库：${result.runId} ${result.status}`);
    if (result.dropped) console.log(`丢弃：回复别人 ${result.dropped.reply_to_others}，回复评论者 ${result.dropped.reply_to_commenters}，转发 ${result.dropped.retweet}`);
    console.log(`保留帖：${result.postsKept ?? 0}`);
    return result;
  } finally { db.close(); }
}

export async function runFetch(runId, flags = {}) {
  const cfg = resolveConfig({ dataDir: flags['data-dir'] });
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const plan = runId ? readPlan(cfg.dataDir, runId) : JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'plans', 'latest.json'), 'utf8'));
  const intervalMs = flags['interval-ms'] != null ? Number(flags['interval-ms']) : undefined;
  const result = await fetchPlan({
    dataDir: cfg.dataDir,
    plan,
    twitterBin: flags['twitter-bin'] || cfg.twitterBin,
    intervalMs: Number.isFinite(intervalMs) ? intervalMs : undefined,
    onProgress: (line) => console.log(line),
  });
  if (result.skipped) console.log(`跳过抓取：${result.reason}`);
  else console.log(`抓取完成：${result.runId}，共调用 ${result.calls} 次，目录 ${result.rawDir}`);
  return result;
}

export async function runCheckSearch(flags = {}) {
  const { cfg, db } = openConfigured(flags);
  try {
    const rows = db.prepare(`SELECT handle, list, status, search_checked_at FROM watchlist WHERE enabled=1 AND status NOT IN ('removed','dead','suspended','not_found','invalid_handle')`).all();
    const listFilter = flags.list || null;
    const staleOnly = flags['stale-only'] === true;
    const cutoff = Date.now() - 24 * 3600e3;
    const targets = rows
      .filter(row => !listFilter || row.list === listFilter)
      .filter(row => !staleOnly || !row.search_checked_at || Date.parse(row.search_checked_at) < cutoff)
      .map(row => row.handle);
    if (!targets.length) {
      console.log('搜索可见性抽检：没有需要检查的账号。');
      return { calls: 0, results: [] };
    }
    const intervalMs = flags['interval-ms'] != null ? Number(flags['interval-ms']) : 3000;
    const res = await checkSearchVisibility({
      db,
      handles: targets,
      twitterBin: flags['twitter-bin'] || cfg.twitterBin,
      intervalMs: Number.isFinite(intervalMs) ? intervalMs : 3000,
      onProgress: (line) => console.log(line),
    });
    for (const item of res.results) {
      const tag = item.visible === true ? '可见' : item.visible === false ? '搜索不可见' : `失败(${item.error})`;
      console.log(`@${item.handle}：${tag}`);
    }
    return res;
  } finally { db.close(); }
}

export async function runNotify(flags = {}) {
  if (flags.setup) {
    const cfg = resolveConfig({ dataDir: flags['data-dir'] });
    assertSafeDataDir(cfg.dataDir, cfg.appRoot);
    ensureLayout(cfg.dataDir);
    const file = writeTelegramConfig(cfg.dataDir, { botToken: flags.token, chatId: flags.chat });
    console.log(`Telegram 配置已保存到 ${file}（权限 600）。`);
    return { saved: file };
  }
  const { cfg, db } = openConfigured(flags);
  try {
    const tg = readTelegramConfig(cfg.dataDir);
    const dryRun = flags['dry-run'] === true;
    if (flags.test) {
      const text = '✅ X 矩阵数据监控：Telegram 推送连通正常。';
      if (dryRun) { console.log(text); return { dryRun: true, text }; }
      if (!tg.enabled) throw new Error('尚未配置 Telegram。请设置 XM_TG_BOT_TOKEN 与 XM_TG_CHAT_ID，或运行 node cli.mjs notify --setup --token <TOKEN> --chat <CHAT_ID>');
      await sendTelegramText({ botToken: tg.botToken, chatId: tg.chatId, text });
      console.log('测试消息已发送到 Telegram。');
      return { sent: 1 };
    }
    if (flags.digest) {
      const text = formatDailyDigest(db, cfg.dataDir);
      if (dryRun) { console.log(text); return { dryRun: true, text }; }
      if (!tg.enabled) throw new Error('尚未配置 Telegram。');
      await sendTelegramText({ botToken: tg.botToken, chatId: tg.chatId, text });
      console.log('每日简报已发送到 Telegram。');
      return { sent: 1 };
    }
    const res = await dispatchAlerts({ db, dataDir: cfg.dataDir, dryRun, includeDailyDigest: flags['auto-digest'] === true });
    if (dryRun) {
      if (!res.alerts.length) console.log('试运行：当前没有新的评论、爆款或异常提醒。');
      else console.log(res.alerts.map(a => a.text).join('\n\n'));
      return res;
    }
    if (res.skipped) console.log('未配置 Telegram 凭证，已更新本地通知基线但未发送。');
    else if (res.sent > 0) console.log(`已通过 Telegram 推送 ${res.sent} 条提醒${res.digestIncluded ? '（含每日简报）' : ''}。`);
    else console.log('没有新的评论、爆款或异常提醒。');
    try {
      const rem = await dispatchDueRemindersToTelegram(cfg.dataDir);
      if (rem.sent > 0) console.log(`已同步推送 ${rem.sent} 条定时工作提醒到 Telegram。`);
    } catch (error) {
      console.error(`定时工作提醒推送失败：${error.message}`);
    }
    return res;
  } finally { db.close(); }
}

export async function runSync(flags = {}) {
  const plan = runPlan(flags);
  if (plan.action !== 'run') return { plan, fetched: null, ingested: null };
  const fetched = await runFetch(plan.run_id, flags);
  if (fetched.skipped) return { plan, fetched, ingested: null };
  const ingested = runIngest(plan.run_id, flags);
  if (flags['no-search'] !== true) {
    await runCheckSearch({ ...flags, 'stale-only': flags['with-search'] !== true });
  }
  if (flags['no-notify'] !== true) {
    try { await runNotify({ ...flags, test: false, digest: false, 'auto-digest': true }); }
    catch (error) { console.error(`Telegram 提醒跳过：${error.message}`); }
  }
  return { plan, fetched, ingested };
}

export function runDemo(flags = {}) {
  const cfg = resolveConfig({ dataDir: flags['data-dir'] });
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const loaded = loadDemo(cfg.dataDir, flags.at ? new Date(flags.at) : new Date());
  console.log(`夹具已入库：${loaded.result.runId}，保留帖 ${loaded.result.postsKept}`);
  return loaded;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { flags, position } = parseArgs(process.argv.slice(2));
  const [command, arg] = position;
  const tunnel = !flags['no-tunnel'];
  try {
    if (command === 'ensure-server') await ensureServer({ tunnel });
    else if (command === 'stop') stopServer();
    else if (command === 'plan') runPlan(flags);
    else if (command === 'fetch') await runFetch(arg, flags);
    else if (command === 'sync') await runSync(flags);
    else if (command === 'check-search') await runCheckSearch(flags);
    else if (command === 'notify') await runNotify(flags);
    else if (command === 'ingest') runIngest(arg, flags);
    else if (command === 'load-demo') runDemo(flags);
    else if (command === 'load-pages-demo') {
      const cfg = resolveConfig({ dataDir: flags['data-dir'] });
      assertSafeDataDir(cfg.dataDir, cfg.appRoot);
      ensureLayout(cfg.dataDir);
      loadPagesDemo(cfg.dataDir, flags.at ? new Date(flags.at) : new Date());
      console.log('矩阵页、帖子明细和系统页的假数据已写入。');
    }
    else if (command === 'load-reports-demo') {
      const cfg = resolveConfig({ dataDir: flags['data-dir'] });
      assertSafeDataDir(cfg.dataDir, cfg.appRoot);
      ensureLayout(cfg.dataDir);
      loadReportsDemo(cfg.dataDir, flags.at ? new Date(flags.at) : new Date());
      console.log('日报、周报、月报的假数据已写入。');
    }
    else if (command === 'load-team-demo') {
      const cfg = resolveConfig({ dataDir: flags['data-dir'] });
      assertSafeDataDir(cfg.dataDir, cfg.appRoot);
      ensureLayout(cfg.dataDir);
      loadTeamDemo(cfg.dataDir, flags.at ? new Date(flags.at) : new Date());
      console.log('团队模式 4 页看板的演示数据已写入。');
    }
    else if (command === 'export' && arg === 'drama-weekly') {
      const { cfg, db } = openConfigured(flags);
      try {
        const out = flags.out || cfg.dramaSheet || path.join(cfg.dataDir, '短剧周数据.xlsx');
        const result = exportDramaSheet({ db, file: out, now: flags.at ? new Date(flags.at) : new Date() });
        console.log(`短剧周表：${result.file}`);
        console.log(`追加周报 ${result.added} 行，粉丝快照 ${result.snapshots} 行。`);
      } finally { db.close(); }
    }
    else if (command === 'ingest-legacy') {
      const files = position.slice(1);
      if (!files.length) throw new Error('用法：node cli.mjs ingest-legacy [--dry-run] <快照.json> [更多文件.csv/.xlsx]');
      const { cfg, db } = openConfigured(flags);
      try {
        const stats = ingestLegacy({ db, files, dryRun: flags['dry-run'] === true });
        const verb = stats.dryRun ? '试运行，没有写入' : '已写入';
        console.log(`历史导入：${verb}`);
        console.log(`文件 ${stats.files} 份`);
        console.log(`粉丝快照 新增 ${stats.accountSnapshots}，重复跳过 ${stats.accountDuplicates}`);
        console.log(`帖子快照 新增 ${stats.postSnapshots}，重复跳过 ${stats.postDuplicates}`);
        console.log(`历史帖 ${stats.legacyPosts}，无法分类 ${stats.unclassified}，转发丢掉 ${stats.repostsDropped}`);
        console.log(`封禁信号 ${stats.suspendedSignals}，不在名单里的快照 ${stats.notListed}，名单更新 ${stats.watchlistUpdated}`);
      } finally { db.close(); }
    }
    else if (command === 'backup') {
      const { cfg, db } = openConfigured(flags);
      try {
        const result = backupDatabase(db, cfg.dataDir, { keep: cfg.backupKeep, force: true });
        console.log(`备份：${result.file}`);
      } finally { db.close(); }
    }
    else if (command === 'restore') {
      if (!arg) throw new Error('用法：node cli.mjs restore <备份文件>');
      const cfg = resolveConfig({ dataDir: flags['data-dir'] });
      assertSafeDataDir(cfg.dataDir, cfg.appRoot);
      const source = path.resolve(arg);
      const target = restoreDatabase(cfg.dataDir, source);
      console.log(`已恢复：${target}`);
    }
    else if (command === 'import-seed') {
      const { db, cfg } = openConfigured({ ...flags, 'no-seed': true });
      try {
        const rows = importSeed(db, cfg.dataDir);
        console.log(`预置名单已写入，表里现在有 ${rows.length} 行。已有的账号不会覆盖。`);
      } finally { db.close(); }
    }
    else {
      console.error('用法：node cli.mjs plan [--list matrix|benchmark] [--day-left N] [--minute-left N] [--at ISO] [--force]');
      console.error('      node cli.mjs fetch [run_id] [--interval-ms N]');
      console.error('      node cli.mjs sync [--list matrix|benchmark] [--force] [--interval-ms N] [--no-search]');
      console.error('      node cli.mjs check-search [--list matrix|benchmark] [--interval-ms N]');
      console.error('      node cli.mjs notify [--test | --digest | --dry-run | --setup --token T --chat C]');
      console.error('      node cli.mjs ingest <run_id>');
      console.error('      node cli.mjs load-demo');
      console.error('      node cli.mjs load-reports-demo');
      console.error('      node cli.mjs load-team-demo');
      console.error('      node cli.mjs export drama-weekly [--out 路径]');
      console.error('      node cli.mjs import-seed');
      console.error('      node cli.mjs ingest-legacy [--dry-run] <文件>...');
      console.error('      node cli.mjs backup');
      console.error('      node cli.mjs restore <备份文件>');
      console.error('      node cli.mjs ensure-server [--no-tunnel] | node cli.mjs stop');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
