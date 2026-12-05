// 本机只读运维控制中心：Twitter CLI 环境体检、主动只读采集调度与单帖详情走势读取。
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseCliJson } from '../adapters/b-twitter-cli.mjs';
import { serverPlist, syncPlist } from './plist.mjs';
import { resolveConfig } from './config.mjs';
import { checkSearchVisibility, fetchPlan } from './fetch.mjs';
import { ingestRun } from './ingest.mjs';
import { bookmarkPermille, deepEngagementShare, detectLang, postSignals } from './insights.mjs';
import { buildPlan, readSyncSchedule, writeSyncSchedule } from './plan.mjs';
import { collectObserverSecrets } from './observer-pool.mjs';
import { rebuildReports } from './reports.mjs';
import { readTeamConfig } from './team-config.mjs';
import { median, viralFlags } from './viral.mjs';

const execFileAsync = promisify(execFile);
const ENV_SAFE_ARGS = new Set(['--version', 'status']);

export async function defaultEnvRunner(bin, args, opts = {}) {
  if (!ENV_SAFE_ARGS.has(args[0])) throw new Error(`拒绝执行非只读环境检测命令：${args[0]}`);
  const env = opts?.env ? { ...process.env, ...opts.env } : process.env;
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
      env,
    });
    return { code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (error) {
    const missing = error?.code === 'ENOENT';
    return {
      code: missing ? 127 : (typeof error.code === 'number' ? error.code : 1),
      missing,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || error.message || ''),
    };
  }
}

// 检测本机 twitter CLI 安装状态、版本号与只读登录会话（绝不返回 Cookie/Token）
export async function inspectTwitterEnv({ twitterBin = 'twitter', runner = defaultEnvRunner } = {}) {
  const checkedAt = new Date().toISOString();
  const ver = await runner(twitterBin, ['--version']);
  if (ver.missing || (ver.code === 127 && !ver.stdout.trim())) {
    return {
      installed: false,
      authenticated: false,
      bin: twitterBin,
      version: '',
      username: '',
      displayName: '',
      checkedAt,
      error: `未找到 twitter CLI（当前路径：${twitterBin}），请先安装 twitter-cli`,
    };
  }
  const versionText = (ver.stdout || ver.stderr || '').trim().split('\n')[0] || '';
  const st = await runner(twitterBin, ['status', '--json']);
  const parsed = parseCliJson(st.stdout);
  const ok = Boolean(parsed?.ok && parsed?.data?.authenticated === true);
  const user = parsed?.data?.user || null;
  const username = String(user?.screenName || user?.username || '').replace(/^@/, '');
  const displayName = String(user?.name || '');
  return {
    installed: true,
    authenticated: ok,
    bin: twitterBin,
    version: versionText,
    username,
    displayName,
    checkedAt,
    error: ok ? '' : (parsed?.error?.message || st.stderr.trim() || '未检测到已登录的 X 会话，请在本机浏览器登录 X 后重试'),
  };
}

export function getAutostartStatus({ agentsDir } = {}) {
  if (process.platform !== 'darwin') {
    return { supported: false, platform: process.platform, enabled: false, serverInstalled: false, syncInstalled: false };
  }
  const dir = agentsDir || path.join(os.homedir(), 'Library', 'LaunchAgents');
  const serverFile = path.join(dir, 'com.x-matrix-monitor.server.plist');
  const syncFile = path.join(dir, 'com.x-matrix-monitor.sync.plist');
  const serverInstalled = fs.existsSync(serverFile);
  const syncInstalled = fs.existsSync(syncFile);
  let runAtLoad = false;
  if (serverInstalled) {
    try {
      const content = fs.readFileSync(serverFile, 'utf8');
      runAtLoad = /<key>RunAtLoad<\/key>\s*<true\/>/.test(content);
    } catch { runAtLoad = false; }
  }
  return {
    supported: true,
    platform: process.platform,
    enabled: serverInstalled && runAtLoad,
    serverInstalled,
    syncInstalled,
    serverPlistPath: serverFile,
  };
}

export function setAutostart(enabled, { dataDir, port, agentsDir, skipLaunchctl = false } = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('开机自启开关目前仅支持 macOS（launchd）');
  }
  const dir = agentsDir || path.join(os.homedir(), 'Library', 'LaunchAgents');
  const serverFile = path.join(dir, 'com.x-matrix-monitor.server.plist');
  const syncFile = path.join(dir, 'com.x-matrix-monitor.sync.plist');
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const runCtl = (args) => {
    if (skipLaunchctl) return true;
    try { execFileSync('/bin/launchctl', args, { stdio: 'ignore' }); return true; }
    catch { return false; }
  };

  if (enabled) {
    const cfg = resolveConfig({ dataDir, port });
    const sched = readSyncSchedule(cfg.dataDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(serverFile, serverPlist(cfg), { mode: 0o644 });
    fs.writeFileSync(syncFile, syncPlist(cfg, sched), { mode: 0o644 });
    runCtl(['bootout', `gui/${uid}`, syncFile]);
    runCtl(['bootstrap', `gui/${uid}`, syncFile]);
    const labelText = [...sched.matrix, ...sched.benchmark, ...(sched.team || [])].join(' / ');
    return {
      ok: true,
      enabled: true,
      message: `已开启后台无终端常驻与开机自启（关闭终端窗口也可持续运行，每日定时采集：${labelText}）`,
      status: getAutostartStatus({ agentsDir: dir }),
    };
  }
  runCtl(['bootout', `gui/${uid}`, syncFile]);
  fs.rmSync(serverFile, { force: true });
  fs.rmSync(syncFile, { force: true });
  return {
    ok: true,
    enabled: false,
    message: '已关闭开机自启与定时抓数配置（当前页面保持可访问，重启电脑后不再自动后台拉起）',
    status: getAutostartStatus({ agentsDir: dir }),
  };
}

export function saveSyncSchedule(input, { dataDir, port, agentsDir, skipLaunchctl = false } = {}) {
  const saved = writeSyncSchedule(dataDir, input);
  let launchdUpdated = false;
  if (process.platform === 'darwin') {
    const st = getAutostartStatus({ agentsDir });
    if (st.enabled || st.syncInstalled) {
      const cfg = resolveConfig({ dataDir, port });
      const dir = agentsDir || path.join(os.homedir(), 'Library', 'LaunchAgents');
      const syncFile = path.join(dir, 'com.x-matrix-monitor.sync.plist');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(syncFile, syncPlist(cfg, saved), { mode: 0o644 });
      if (!skipLaunchctl) {
        const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
        try { execFileSync('/bin/launchctl', ['bootout', `gui/${uid}`, syncFile], { stdio: 'ignore' }); } catch { /* 忽略未加载状态 */ }
        try { execFileSync('/bin/launchctl', ['bootstrap', `gui/${uid}`, syncFile], { stdio: 'ignore' }); } catch { /* 忽略错误 */ }
      }
      launchdUpdated = true;
    }
  }
  return {
    ok: true,
    schedule: saved,
    launchdUpdated,
    message: launchdUpdated ? '已保存定时采集时段，并同步刷新 macOS 后台定时任务' : '已保存定时采集时段（开启下方后台自启后自动按此时段运行）',
  };
}

// 维护本机手动采集任务的单例状态，避免重复并发触发
export function createOpsController({ db, dataDir, twitterBin = 'twitter', onDone, envRunner } = {}) {
  const state = {
    running: false,
    task: '',
    startedAt: '',
    finishedAt: '',
    lastResult: null,
    lastError: '',
    env: null,
  };

  async function checkEnv() {
    const res = await inspectTwitterEnv({ twitterBin, runner: envRunner || defaultEnvRunner });
    state.env = res;
    return res;
  }

  function triggerSync(scope = 'matrix') {
    if (!['matrix', 'benchmark', 'team', 'search'].includes(scope)) {
      throw new Error('不支持的采集范围');
    }
    if (state.running) {
      throw new Error(`已有任务正在运行（${state.task}），请稍候完成`);
    }
    const labels = {
      matrix: '手动采集矩阵账号',
      benchmark: '手动采集参考对标',
      team: '手动采集团队账号',
      search: '手动搜索可见性体检',
    };
    state.running = true;
    state.task = labels[scope];
    state.startedAt = new Date().toISOString();
    state.finishedAt = '';
    state.lastError = '';

    Promise.resolve().then(async () => {
      if (scope === 'search') {
        const handles = db.prepare(`SELECT handle FROM watchlist WHERE enabled=1 AND list='matrix' AND IFNULL(status,'') NOT IN ('removed','paused','archived') ORDER BY handle`).all().map(r => r.handle);
        const res = await checkSearchVisibility({ db, dataDir, handles, twitterBin, intervalMs: 1200 });
        const hiddenCount = res.results.filter(r => r.visible === false).length;
        state.lastResult = {
          scope,
          summary: handles.length ? `完成 ${res.results.length} 个账号搜索体检，其中 ${hiddenCount} 个搜索不可见` : '当前没有可体检的启用矩阵账号',
          calls: res.calls,
          at: new Date().toISOString(),
        };
        return;
      }
      const teamConfig = scope === 'team' ? readTeamConfig(dataDir) : null;
      const plan = buildPlan({
        db,
        now: new Date(),
        list: scope,
        force: true,
        dayLeft: scope === 'team' ? (teamConfig.teamDayCap + 100) : 900,
        teamConfig,
      });
      if (plan.action !== 'run') {
        state.lastResult = {
          scope,
          summary: `跳过：${plan.reason || '当前没有可采集的启用账号'}`,
          calls: 0,
          at: new Date().toISOString(),
        };
        return;
      }
      const fetched = await fetchPlan({ dataDir, plan, twitterBin, intervalMs: 1200 });
      const ingested = ingestRun({ db, dataDir, plan, rawDir: fetched.rawDir, now: new Date() });
      if (scope !== 'team') rebuildReports(db, new Date());
      const deferredNote = plan.deferred_handles?.length ? `（本轮轮转顺延 ${plan.deferred_handles.length} 个号）` : '';
      state.lastResult = {
        scope,
        summary: `采集完成：入库 ${ingested.postsKept ?? 0} 条，成功 ${ingested.accountsOk ?? 0} 个号${deferredNote}`,
        calls: fetched.calls || 0,
        at: new Date().toISOString(),
      };
    }).catch((error) => {
      state.lastError = String(error?.message || error).slice(0, 200);
    }).finally(() => {
      state.running = false;
      state.finishedAt = new Date().toISOString();
      try { onDone?.(); } catch { /* 忽略回调错误 */ }
    });

    return getState();
  }

  function getState() {
    return {
      running: state.running,
      task: state.task,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      lastResult: state.lastResult,
      lastError: state.lastError,
      env: state.env,
    };
  }

  return { checkEnv, triggerSync, getState };
}

// 按需读取单条推文的完整文案、历次采样走势（post_snapshots）与同号中位对比
export function loadPostDetail(db, postId, now = new Date()) {
  const id = String(postId || '').trim();
  if (!id) return null;
  const post = db.prepare(`
    SELECT p.post_id, p.handle, p.kind, p.created_at, p.text, p.url, p.first_seen, p.last_fetched,
           w.display_name, w.list, w."group" AS group_name
    FROM posts p
    LEFT JOIN watchlist w ON w.handle = p.handle COLLATE NOCASE
    WHERE p.post_id = ?
  `).get(id);
  if (!post) return null;

  const rawSnaps = db.prepare(`
    SELECT fetched_at, impressions, likes, reposts, replies, quotes, bookmarks
    FROM post_snapshots
    WHERE post_id = ?
    ORDER BY fetched_at ASC, id ASC
  `).all(id);
  // 合并同一分钟内且指标完全相同的重复采样记录，避免时间轴重复点
  const snaps = [];
  for (const s of rawSnaps) {
    const prev = snaps[snaps.length - 1];
    const minKey = String(s.fetched_at || '').slice(0, 16);
    const prevKey = prev ? String(prev.fetched_at || '').slice(0, 16) : '';
    if (prev && minKey === prevKey && prev.impressions === s.impressions && prev.likes === s.likes && prev.bookmarks === s.bookmarks) {
      continue;
    }
    snaps.push(s);
  }
  const latest = snaps.length ? snaps[snaps.length - 1] : null;

  // 同账号近 30 天其它帖子的最新浏览，用于中位数对比与爆款判定
  const since30 = new Date(now.getTime() - 30 * 864e5).toISOString();
  const peerRows = db.prepare(`
    WITH latest AS (
      SELECT post_id, impressions,
             ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY fetched_at DESC, id DESC) AS rn
      FROM post_snapshots
    )
    SELECT p.post_id, l.impressions
    FROM posts p
    LEFT JOIN latest l ON l.post_id = p.post_id AND l.rn = 1
    WHERE p.handle = ? COLLATE NOCASE
      AND p.kind IN ('original', 'quote', 'self_reply')
      AND p.created_at >= ?
      AND p.post_id != ?
  `).all(post.handle, since30, id);
  const peerViews = peerRows.map(r => r.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
  const peerMedian = peerViews.length ? Math.round(median(peerViews)) : null;

  const imp = latest?.impressions ?? null;
  const likes = latest?.likes ?? null;
  const reposts = latest?.reposts ?? null;
  const replies = latest?.replies ?? null;
  const quotes = latest?.quotes ?? null;
  const bookmarks = latest?.bookmarks ?? null;
  const parts = [likes, reposts, replies, quotes, bookmarks];
  const engagementRate = imp != null && imp > 0 && parts.some(v => v != null)
    ? Math.round((parts.reduce((s, v) => s + (v || 0), 0) / imp) * 1000) / 10
    : null;
  const signals = postSignals(post.text || '');

  return {
    postId: post.post_id,
    handle: post.handle,
    displayName: post.display_name || `@${post.handle}`,
    list: post.list || 'matrix',
    group: post.group_name || '',
    kind: post.kind,
    createdAt: post.created_at,
    text: post.text || '',
    url: post.url || '',
    firstSeen: post.first_seen,
    lastFetched: post.last_fetched,
    lang: detectLang(post.text || ''),
    hasHashtag: signals.hasHashtag,
    hasExternalLink: signals.hasExternalLink,
    impressions: imp,
    likes,
    reposts,
    replies,
    quotes,
    bookmarks,
    engagementRate,
    deepShare: deepEngagementShare({ likes, reposts, replies, quotes, bookmarks }),
    bookmarkPermille: bookmarkPermille(imp, bookmarks),
    viral: viralFlags(imp, peerViews),
    peerMedian,
    ratioToMedian: imp != null && peerMedian && peerMedian > 0 ? Math.round((imp / peerMedian) * 10) / 10 : null,
    snapshots: snaps.map(s => ({
      at: s.fetched_at,
      impressions: s.impressions ?? null,
      likes: s.likes ?? null,
      reposts: s.reposts ?? null,
      replies: s.replies ?? null,
      quotes: s.quotes ?? null,
      bookmarks: s.bookmarks ?? null,
    })),
  };
}

// 按月查询自有矩阵账号的全部发帖（支持翻阅 1-12 月任意月份）
export function loadCalendarMonth(db, ym) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(ym || '').trim());
  if (!match) throw new Error('月份格式须为 YYYY-MM');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new Error('月份须在 01 到 12 之间');
  const startIso = new Date(`${year}-${String(month).padStart(2, '0')}-01T00:00:00+08:00`).toISOString();
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const endIso = new Date(`${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+08:00`).toISOString();

  const rows = db.prepare(`
    WITH latest AS (
      SELECT post_id, impressions, likes, reposts, replies, quotes, bookmarks,
             ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY fetched_at DESC, id DESC) AS rn
      FROM post_snapshots
    )
    SELECT p.post_id, p.handle, p.kind, p.created_at, p.text, p.url,
           w.display_name, w.list,
           l.impressions, l.likes, l.reposts, l.replies, l.quotes, l.bookmarks
    FROM posts p
    JOIN watchlist w ON w.handle = p.handle COLLATE NOCASE
    LEFT JOIN latest l ON l.post_id = p.post_id AND l.rn = 1
    WHERE w.list = 'matrix' AND IFNULL(w.status, '') != 'removed'
      AND p.kind IN ('original', 'quote', 'self_reply')
      AND p.created_at >= ? AND p.created_at < ?
    ORDER BY p.created_at DESC
  `).all(startIso, endIso);

  const byHandleViews = new Map();
  for (const r of rows) {
    if (r.impressions == null) continue;
    const arr = byHandleViews.get(r.handle) || [];
    arr.push(r.impressions);
    byHandleViews.set(r.handle, arr);
  }

  return rows.map(row => {
    const imp = row.impressions ?? null;
    const likes = row.likes ?? null;
    const reposts = row.reposts ?? null;
    const replies = row.replies ?? null;
    const quotes = row.quotes ?? null;
    const bookmarks = row.bookmarks ?? null;
    const parts = [likes, reposts, replies, quotes, bookmarks];
    const engagementRate = imp != null && imp > 0 && parts.some(v => v != null)
      ? Math.round((parts.reduce((s, v) => s + (v || 0), 0) / imp) * 1000) / 10
      : null;
    const peerViews = (byHandleViews.get(row.handle) || []).filter((_, i, a) => a.length > 1);
    return {
      postId: row.post_id,
      handle: row.handle,
      displayName: row.display_name || `@${row.handle}`,
      list: row.list || 'matrix',
      kind: row.kind,
      createdAt: row.created_at,
      text: row.text || '',
      url: row.url || '',
      impressions: imp,
      likes,
      reposts,
      replies,
      quotes,
      bookmarks,
      engagementRate,
      viral: viralFlags(imp, peerViews),
    };
  });
}

// 严格脱敏过滤：抹除密钥、Token、Cookie、查询口令与本机用户路径，确保导出日志可安全发送排查
export function sanitizeLogText(text, secrets = []) {
  let out = String(text || '');
  const home = os.homedir();
  if (home) out = out.replaceAll(home, '~');
  for (const s of secrets) {
    const val = String(s || '').trim();
    if (val.length >= 4) out = out.replaceAll(val, '[REDACTED]');
  }
  out = out
    .replace(/:\/\/([^:@/\s]+):([^@/\s]+)@/g, '://$1:***@')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(xm_key=|auth_token=|ct0=)[^;\s"'&]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_\-]{8,})/g, '[REDACTED]')
    .replace(/\b\d{6,12}:[A-Za-z0-9_\-]{20,}\b/g, '[REDACTED_TG_TOKEN]')
    .replace(/("?(?:apiKey|botToken|token|password|secret|cookie|authorization|auth_token|ct0)"?\s*[:=]\s*"?)[^"\s,}]+/gi, '$1[REDACTED]');
  return out;
}

function readTailLines(filePath, maxLines = 60) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, 64 * 1024);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(readSize);
    try {
      fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-maxLines);
  } catch {
    return [];
  }
}

function collectSecrets(dataDir) {
  const list = [];
  const tryRead = (file) => {
    try { return fs.readFileSync(path.join(dataDir, file), 'utf8').trim(); }
    catch { return ''; }
  };
  const key = tryRead('access.key');
  if (key) list.push(key);
  for (const name of ['telegram.json', 'ai.json']) {
    const raw = tryRead(name);
    if (!raw) continue;
    try {
      const obj = JSON.parse(raw);
      if (obj.botToken) list.push(obj.botToken);
      if (obj.chatId) list.push(String(obj.chatId));
      if (obj.apiKey) list.push(obj.apiKey);
    } catch { /* 忽略损坏配置文件 */ }
  }
  for (const secret of collectObserverSecrets(dataDir)) list.push(secret);
  return list;
}

// 生成结构化脱敏诊断报告（纯文本，供用户一键复制或下载反馈）
export function buildDiagnosticsReport({ db, dataDir, opsState = null, now = new Date() }) {
  const secrets = collectSecrets(dataDir);
  const autostart = getAutostartStatus();
  const dbPath = path.join(dataDir, 'monitor.db');
  const dbSizeKb = fs.existsSync(dbPath) ? Math.round(fs.statSync(dbPath).size / 1024) : 0;
  const countOf = (sql) => {
    try { return db.prepare(sql).get()?.c ?? 0; }
    catch { return -1; }
  };
  const runs = (() => {
    try {
      return db.prepare('SELECT run_id, lists, status, started_at, finished_at, calls, posts_kept, accounts_ok, accounts_failed, note FROM runs ORDER BY started_at DESC LIMIT 10').all();
    } catch { return []; }
  })();
  const statusDist = (() => {
    try {
      return db.prepare('SELECT list, status, COUNT(*) AS c FROM watchlist GROUP BY list, status ORDER BY list, status').all();
    } catch { return []; }
  })();
  const logFiles = [
    path.join(dataDir, 'logs', 'server.err.log'),
    path.join(dataDir, 'logs', 'sync.err.log'),
    path.join(dataDir, 'server.err.log'),
    path.join(dataDir, 'sync.err.log'),
  ];
  const errBlocks = [];
  for (const lf of logFiles) {
    const lines = readTailLines(lf, 40);
    if (lines.length) {
      errBlocks.push(`--- ${path.basename(lf)} (末 ${lines.length} 行) ---\n${lines.join('\n')}`);
    }
  }

  const sections = [
    '=== X 矩阵数据监控 · 脱敏诊断报告 ===',
    `生成时间: ${now.toISOString()}`,
    `运行环境: ${process.platform} ${process.arch} · Node ${process.version}`,
    `服务运行时长: ${Math.round(process.uptime())}s · 开机自启: ${autostart.supported ? (autostart.enabled ? '已开启' : '未开启') : '不支持'}`,
    `数据库规模: ${dbSizeKb} KB · watchlist=${countOf('SELECT COUNT(*) AS c FROM watchlist')} · posts=${countOf('SELECT COUNT(*) AS c FROM posts')} · post_snapshots=${countOf('SELECT COUNT(*) AS c FROM post_snapshots')} · account_snapshots=${countOf('SELECT COUNT(*) AS c FROM account_snapshots')}`,
    `采集通道: ${opsState?.env ? `installed=${opsState.env.installed}, auth=${opsState.env.authenticated}, ver=${opsState.env.version || '-'}` : '未体检'} · running=${Boolean(opsState?.running)}${opsState?.lastError ? ` · lastError=${opsState.lastError}` : ''}`,
    '',
    '--- 名单状态分布 ---',
    statusDist.length ? statusDist.map(r => `${r.list} / ${r.status || 'null'}: ${r.c}`).join('\n') : '(无)',
    '',
    '--- 最近 10 次采集记录 ---',
    runs.length ? runs.map(r => `${r.started_at || '-'} | ${r.status} | lists=${r.lists} | calls=${r.calls ?? 0} | ok=${r.accounts_ok ?? 0} | fail=${r.accounts_failed ?? 0} | kept=${r.posts_kept ?? 0}${r.note ? ` | note=${r.note}` : ''}`).join('\n') : '(无)',
    '',
    '--- 后端错误日志 ---',
    errBlocks.length ? errBlocks.join('\n\n') : '(近期无后端错误日志)',
  ];

  return sanitizeLogText(sections.join('\n'), secrets);
}
