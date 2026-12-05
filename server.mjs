// 监控与本机运维服务：严禁向 X 发起任何发帖、点赞、关注、评论、转发或私信写操作。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { assertSafeDataDir, ensureLayout, resolveConfig } from './lib/config.mjs';
import { openDatabase } from './lib/db.mjs';
import { COOKIE_NAME, cookieHeader, ensureAccessKey, readCookie, verifyAccess } from './lib/auth.mjs';
import { requestAllowed } from './lib/guard.mjs';
import { readTunnel } from './lib/tunnel.mjs';
import { readBriefing } from './lib/insights.mjs';
import { askAiAssistant, generateAiBriefing, readAiConfig, writeAiConfig } from './lib/ai-briefing.mjs';
import { computeKpiProgress, writeKpiConfig } from './lib/kpi.mjs';
import { loadAccountAnalytics, loadAccountCurves, loadMatrixBundle, loadPausedAccounts, loadPosts, rangeSinceIso } from './lib/matrix-query.mjs';
import { TOOL_DEFS } from './lib/mcp-tools.mjs';
import { TEAM_TOOL_DEFS } from './lib/mcp-team-tools.mjs';
import { readTelegramConfig, sendTelegramText, writeTelegramConfig } from './lib/notify.mjs';
import { listObserversPublic, removeObserver, resetObserverCooldown, testObserver, upsertObserver } from './lib/observer-pool.mjs';
import { createObserverLoginController } from './lib/observer-auth.mjs';
import { buildDiagnosticsReport, createOpsController, defaultEnvRunner, getAutostartStatus, loadCalendarMonth, loadPostDetail, saveSyncSchedule, setAutostart } from './lib/ops.mjs';
import {
  addExperiment,
  applyRescueDecision,
  batchCheckin,
  buildOpsMapForOverview,
  buildOpsWorkbench,
  deleteExperiment,
  renderPlaybookMarkdown,
  shanghaiTimeHM,
  toggleCheckin,
  updateAccountOpsMeta,
  updateExperimentVerdict,
} from './lib/ops-advisor.mjs';
import { deleteSopTemplate, resetSopTemplates, upsertSopTemplate } from './lib/sop-store.mjs';
import { applyReminderAction, dispatchDueRemindersToTelegram, evaluateReminders } from './lib/reminders.mjs';
import { loadStoredReports, rebuildReports } from './lib/reports.mjs';
import { backupDatabase } from './lib/backup.mjs';
import { LIMITS, readSyncSchedule } from './lib/plan.mjs';
import { shanghaiDate } from './lib/dates.mjs';
import { healthIssues } from './lib/review.mjs';
import {
  addTeamAccount,
  batchUpdateTeamAccounts,
  commitTeamImport,
  exportTeamAccountsCsv,
  listTeamAccounts,
  previewTeamImport,
  teamTemplateCsv,
  updateTeamAccount,
} from './lib/team-accounts.mjs';
import { readTeamConfig, writeTeamConfig } from './lib/team-config.mjs';
import { loadTeamAccountPosts, loadTeamHealthDetail, loadTeamMemberDetail, loadTeamOverview, loadTeamRankings, loadTeamWeeklyReport } from './lib/team-query.mjs';
import { applyWatchAction, markChecking, readNotices, seedIfNew, syncWatchlist } from './lib/watchlist.mjs';
import { probeAccount } from './lib/fetch.mjs';

const SECURITY = {
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

const REJECT_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>需要访问口令 · X 矩阵数据监控</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f5f7;color:#1d1d1f;font:15px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif}
  .panel{width:min(440px,calc(100% - 32px));background:#fff;border-radius:20px;box-shadow:0 1px 2px rgba(0,0,0,.04),0 6px 20px rgba(0,0,0,.05);padding:28px 32px}
  h1{margin:0;font-size:22px;font-weight:600}
</style>
</head>
<body>
  <div class="panel">
    <h1>需要访问口令</h1>
  </div>
</body>
</html>`;

const STATIC_FILES = {
  '/static/mt.css': ['web/mt.css', 'text/css; charset=utf-8'],
  '/static/icons.js': ['web/icons.js', 'text/javascript; charset=utf-8'],
  '/static/mt.js': ['web/mt.js', 'text/javascript; charset=utf-8'],
  '/static/editorial.js': ['web/editorial.js', 'text/javascript; charset=utf-8'],
  '/static/ops.js': ['web/ops.js', 'text/javascript; charset=utf-8'],
  '/static/team.js': ['web/team.js', 'text/javascript; charset=utf-8'],
  '/static/app.js': ['web/app.js', 'text/javascript; charset=utf-8'],
  '/static/fx.js': ['web/fx.js', 'text/javascript; charset=utf-8'],
  '/static/metrics.js': ['web/metrics.js', 'text/javascript; charset=utf-8'],
  '/static/icon-180.png': ['web/icon-180.png', 'image/png'],
  '/static/icon-512.png': ['web/icon-512.png', 'image/png'],
  '/static/x.svg': ['web/logos/x.svg', 'image/svg+xml'],
  '/static/fonts/Geist-Variable.woff2': ['web/fonts/Geist-Variable.woff2', 'font/woff2'],
  '/static/fonts/GeistMono-Variable.woff2': ['web/fonts/GeistMono-Variable.woff2', 'font/woff2'],
};

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''));
}

function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}, req = null) {
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  if (req && acceptsGzip(req) && raw.length > 2048 && !extra['content-encoding']) {
    const gz = zlib.gzipSync(raw, { level: 6 });
    res.writeHead(code, { 'content-type': type, 'content-encoding': 'gzip', vary: 'Accept-Encoding', ...SECURITY, ...extra });
    res.end(gz);
    return;
  }
  res.writeHead(code, { 'content-type': type, ...SECURITY, ...extra });
  res.end(raw);
}

const FINGERPRINT_FILES = ['monitor.db', 'monitor.db-wal', 'briefing.json', 'kpi.json', 'telegram.json', 'ai.json', 'reminders.json', 'quota.json', 'watchlist.csv', 'team.json', 'observers.json', 'sop-templates.json'];
function dataFingerprint(dataDir, opsState, epoch) {
  const parts = [String(epoch), shanghaiDate(new Date()), opsState.running ? '1' : '0', opsState.finishedAt || '', opsState.env?.checkedAt || ''];
  for (const name of FINGERPRINT_FILES) {
    try {
      const st = fs.statSync(path.join(dataDir, name));
      parts.push(`${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push('-');
    }
  }
  return parts.join('|');
}

function telegramPublicStatus(dataDir) {
  const tg = readTelegramConfig(dataDir);
  return {
    enabled: tg.enabled,
    hasToken: Boolean(tg.botToken),
    chatId: tg.chatId || '',
  };
}

function aiPublicStatus(dataDir) {
  const ai = readAiConfig(dataDir);
  return {
    enabled: ai.enabled,
    hasKey: Boolean(ai.apiKey),
    baseUrl: ai.baseUrl || '',
    model: ai.model || '',
  };
}

function statusBody(dataDir, db, opsState = null, teamProbe = null, observerLoginState = null) {
  const tunnel = readTunnel(dataDir);
  const now = new Date();
  const posts60 = loadPosts(db, now, { days: 60 });
  const since30 = rangeSinceIso('30d', now);
  const posts = posts60.filter(p => p.createdAt && p.createdAt >= since30);
  const matrixViews = loadMatrixBundle(db, now, posts60);
  const matrix = matrixViews['7d'].rows;
  const listed = db.prepare(`SELECT handle, list, "group" AS group_name, display_name, enabled, note, status, status_detail, last_ok_at, added_at, sop_id, stage_override, warming_start, account_role, is_blue_v FROM watchlist WHERE list IN ('matrix','benchmark') ORDER BY CASE WHEN list='matrix' THEN 0 ELSE 1 END, handle`).all();
  const { opsMap, templates: sopTemplates } = buildOpsMapForOverview(db, dataDir, { now, posts, bundle: matrixViews });
  const issues = [
    ...healthIssues({
      accounts: listed.map(account => ({ identity: account.handle, status: account.status, enabled: account.enabled !== 0, lastSuccess: account.last_ok_at })),
      now: now.getTime(),
    }),
    ...readNotices(dataDir).map(notice => ({ level: notice.level || 'warn', code: notice.code, text: notice.text })),
  ];
  const fresh = matrix.some(row => row.source === 'A' && !row.stale);
  const cached = matrix.some(row => row.stale);
  return {
    name: 'X 矩阵数据监控',
    empty: matrix.length === 0,
    now: now.toISOString(),
    sources: {
      A: fresh ? { state: 'ok', label: '数据源 A 公开接口' } : { state: 'warn', label: '数据源 A 未运行' },
      B: { state: 'warn', label: '数据源 B 未启用' },
      C: cached ? { state: 'warn', label: '数据源 C 有缓存' } : { state: 'warn', label: '数据源 C 无缓存' },
    },
    tunnel: { base: tunnel.base, at: tunnel.at },
    unavailable: ['主页访问', '链接点击'],
    runs: db.prepare('SELECT run_id, source, lists, status, started_at, finished_at, calls, posts_kept, accounts_ok, accounts_failed, quota_day_left, note, slot FROM runs ORDER BY started_at DESC LIMIT 12').all(),
    posts,
    quota: quotaView(db, dataDir, now),
    conflicts: conflictFiles(dataDir),
    dead: listed.filter(account => ['dead', 'suspended', 'not_found'].includes(account.status)).map(account => ({
      handle: account.handle,
      status: account.status,
      detail: account.status_detail || '',
      list: account.list,
    })),
    watchlist: listed.map(account => ({
      handle: account.handle,
      list: account.list,
      group: account.group_name || '',
      display_name: account.display_name || '',
      enabled: account.enabled !== 0,
      note: account.note || '',
      status: account.status || 'pending',
      detail: account.status_detail || '',
      added_at: account.added_at || '',
      sop_id: account.sop_id || '',
      stage_override: account.stage_override || '',
      warming_start: account.warming_start || '',
      account_role: account.account_role || '',
      is_blue_v: Number(account.is_blue_v) === 1,
    })),
    opsMap,
    sopTemplates,
    matrix,
    matrixViews,
    pausedAccounts: loadPausedAccounts(db, now, posts),
    accountCurves: loadAccountCurves(db, now, posts),
    accountAnalytics: loadAccountAnalytics(db, now, posts),
    kpi: computeKpiProgress(db, dataDir, now),
    telegram: telegramPublicStatus(dataDir),
    ai: aiPublicStatus(dataDir),
    mcp: {
      serverName: 'x-matrix-monitor',
      command: process.execPath,
      entryPath: path.resolve(import.meta.dirname, 'mcp.mjs'),
      dataDir,
      tools: TOOL_DEFS.map(t => ({ name: t.name, description: t.description })),
    },
    teamMcp: {
      serverName: 'x-team-monitor',
      command: process.execPath,
      entryPath: path.resolve(import.meta.dirname, 'mcp-team.mjs'),
      dataDir,
      tools: TEAM_TOOL_DEFS.map(t => ({ name: t.name, description: t.description })),
    },
    reminders: evaluateReminders(dataDir, now),
    autostart: getAutostartStatus(),
    syncSchedule: readSyncSchedule(dataDir),
    teamConfig: readTeamConfig(dataDir),
    observers: listObserversPublic(dataDir, now),
    observerLogin: observerLoginState || { supported: false, state: 'idle', label: '', message: '' },
    teamProbe: teamProbe || { active: false, seq: 0 },
    ops: opsState || { running: false, task: '', startedAt: '', finishedAt: '', lastResult: null, lastError: '', env: null },
    briefing: readBriefing(dataDir),
    reports: reportsFor(db, now),
    health: { issues },
  };
}

function reportsFor(db, now) {
  const stored = loadStoredReports(db, now);
  if (stored.day && stored.week && stored.month) return stored;
  rebuildReports(db, now);
  return loadStoredReports(db, now);
}

function conflictFiles(dataDir) {
  try { return fs.readdirSync(dataDir).filter(name => name.startsWith('watchlist.conflict-') && name.endsWith('.csv')).sort(); }
  catch { return []; }
}

function quotaView(db, dataDir, now) {
  const day = shanghaiDate(now);
  const runs = db.prepare(`SELECT calls, lists, started_at, status FROM runs`).all();
  // 个人配额仅统计个人采集（matrix / benchmark），与团队独立配额隔离
  const used = runs
    .filter(run => {
      if (!run.started_at || shanghaiDate(run.started_at) !== day || !['ok', 'partial'].includes(run.status)) return false;
      return !String(run.lists || '').includes('"team"');
    })
    .reduce((sum, run) => sum + (run.calls || 0), 0);
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'quota.json'), 'utf8')); } catch { /* 还没有额度文件 */ }
  return {
    dayCap: LIMITS.dayCap,
    minuteCap: LIMITS.minuteCap,
    reserve: LIMITS.reserve,
    dayUsed: used,
    dayLeft: saved.day_left ?? null,
    minuteLeft: saved.minute_left ?? null,
  };
}

function manifest() {
  return {
    name: 'X 矩阵数据监控',
    short_name: 'X矩阵',
    start_url: '/',
    display: 'standalone',
    background_color: '#f5f5f7',
    theme_color: '#f5f5f7',
    icons: [
      { src: '/static/icon-180.png', sizes: '180x180', type: 'image/png' },
      { src: '/static/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}

function readJson(req, { maxBytes = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let oversized = false;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        oversized = true;
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (oversized) { resolve(null); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { resolve(null); }
    });
    req.on('error', (err) => {
      if (oversized) resolve(null);
      else reject(err);
    });
  });
}

export function createHandler({ appRoot, dataDir, key, db, twitterBin = 'twitter', allowedHosts = [], probeRunner, envRunner, fetchImpl, observerLoginCtrl }) {
  const observerLogin = observerLoginCtrl || createObserverLoginController();
  const probing = new Set();
  const probeQueue = [];
  let probeWorkerActive = false;
  let probeDoneSeq = 0;
  const staticCache = new Map();
  let cacheEpoch = 0;
  let statusCache = { fp: '', raw: null, gz: null };
  let opsWbCache = { key: '', raw: null, gz: null };
  const teamCache = new Map();
  const TEAM_CACHE_MAX = 40;
  const invalidateCache = () => {
    cacheEpoch += 1;
    statusCache = { fp: '', raw: null, gz: null };
    opsWbCache = { key: '', raw: null, gz: null };
    teamCache.clear();
  };
  const sendCachedTeamJson = (req, res, viewerOwner, url, computeFn) => {
    try {
      const fp = dataFingerprint(dataDir, ops.getState(), cacheEpoch);
      const cacheKey = `${fp}|${viewerOwner}|${url.pathname}${url.search}`;
      let entry = teamCache.get(cacheKey);
      if (entry) {
        // LRU 刷新位置
        teamCache.delete(cacheKey);
        teamCache.set(cacheKey, entry);
      } else {
        const result = computeFn();
        if (result && result.__httpStatus) {
          return send(res, result.__httpStatus, result.body, 'application/json; charset=utf-8', {}, req);
        }
        const raw = Buffer.from(JSON.stringify(result), 'utf8');
        entry = { raw, gz: null };
        if (teamCache.size >= TEAM_CACHE_MAX) {
          const oldest = teamCache.keys().next().value;
          if (oldest !== undefined) teamCache.delete(oldest);
        }
        teamCache.set(cacheKey, entry);
      }
      if (acceptsGzip(req) && entry.raw.length > 2048) {
        if (!entry.gz) entry.gz = zlib.gzipSync(entry.raw, { level: 6 });
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'gzip', vary: 'Accept-Encoding', ...SECURITY });
        res.end(entry.gz);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY });
      res.end(entry.raw);
    } catch (error) {
      return send(res, 400, { error: error.message });
    }
  };
  const ops = createOpsController({ db, dataDir, twitterBin, envRunner, onDone: invalidateCache });
  // 轻量串行队列：避免批量导入触发探活时多路并发争抢观察号池文件与本地 CLI
  const drainProbeQueue = () => {
    if (probeWorkerActive) return;
    const next = probeQueue.shift();
    if (!next) return;
    probeWorkerActive = true;
    const opts = { db, dataDir, handle: next.handle, twitterBin };
    if (probeRunner) opts.runner = probeRunner;
    Promise.resolve()
      .then(() => probeAccount(opts))
      .catch((error) => {
        try {
          db.prepare(`UPDATE watchlist SET status='error', status_detail=?, updated_at=?, updated_by='probe' WHERE handle=? COLLATE NOCASE`)
            .run(`检测异常：${String(error?.message || error).slice(0, 120)}`, new Date().toISOString(), next.handle);
        } catch { /* 数据库已关闭时忽略 */ }
      })
      .finally(() => {
        probing.delete(next.keyLower);
        probeWorkerActive = false;
        probeDoneSeq += 1;
        invalidateCache();
        if (probeQueue.length) drainProbeQueue();
      });
  };
  const triggerProbe = (handle) => {
    const keyLower = String(handle || '').toLowerCase();
    if (!keyLower || probing.has(keyLower)) return;
    probing.add(keyLower);
    probeQueue.push({ handle, keyLower });
    drainProbeQueue();
  };
  const viewerOwnerOf = (req) => {
    const bound = String(req?.access?.owner || '').trim();
    if (bound) return bound;
    return readTeamConfig(dataDir).selfOwnerName;
  };
  const handle = async function handle(req, res) {
    const port = req.socket.localPort;
    const tunnel = readTunnel(dataDir);
    const allowed = requestAllowed(req, { port, tunnelHostname: tunnel.hostname, allowedHosts });
    if (!allowed.ok) return send(res, allowed.status, { error: allowed.error });
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const cookieAuth = verifyAccess(readCookie(req.headers.cookie, COOKIE_NAME), key);
    const queryKey = url.searchParams.get('key');
    const queryAuth = queryKey != null ? verifyAccess(queryKey, key) : { ok: false, role: null, owner: null };
    if (!cookieAuth.ok) {
      if (queryAuth.ok) {
        const forwardedHttps = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
        const secure = forwardedHttps || (Boolean(tunnel.hostname) && (allowed.host === tunnel.hostname || allowed.host === `${tunnel.hostname}:443`));
        return send(res, 302, '', 'text/plain; charset=utf-8', {
          'set-cookie': cookieHeader(key, { secure }),
          location: url.pathname || '/',
        });
      }
      if (url.pathname.startsWith('/api/')) return send(res, 401, { error: '需要访问口令' });
      return send(res, 401, REJECT_HTML, 'text/html; charset=utf-8');
    }
    req.access = cookieAuth;
    if (req.method === 'POST' && url.pathname === '/api/watchlist') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        const result = applyWatchAction(db, dataDir, body);
        invalidateCache();
        if ((body.action === 'add' && body.probe === true) || body.action === 'probe') {
          if (body.action === 'add') markChecking(db, result.handle);
          triggerProbe(result.handle);
          return send(res, 200, { ...result, status: 'checking' });
        }
        return send(res, 200, result);
      }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/kpi') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        writeKpiConfig(dataDir, {
          monthlyImpressionsTarget: body.monthlyImpressionsTarget,
          cycleStartDay: body.cycleStartDay ?? 1,
        });
        invalidateCache();
        return send(res, 200, { ok: true, kpi: computeKpiProgress(db, dataDir, new Date()) });
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/telegram') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        const current = readTelegramConfig(dataDir);
        if (body.action === 'test') {
          if (!current.botToken || !current.chatId) throw new Error('请先填写并保存 Bot Token 与 Chat ID');
          await sendTelegramText({
            botToken: current.botToken,
            chatId: current.chatId,
            text: `✅ X 矩阵数据监控 Telegram 测试消息\n时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}`,
            fetchImpl: fetchImpl || fetch,
          });
          return send(res, 200, { ok: true, sent: true });
        }
        const token = String(body.botToken || '').trim() || current.botToken;
        const chatId = String(body.chatId ?? current.chatId).trim();
        const enabled = body.enabled !== false && body.enabled !== 0;
        writeTelegramConfig(dataDir, { botToken: token, chatId, enabled });
        invalidateCache();
        return send(res, 200, { ok: true, telegram: telegramPublicStatus(dataDir) });
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/ai') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        const current = readAiConfig(dataDir);
        if (body.action === 'generate') {
          const briefing = await generateAiBriefing({ db, dataDir, config: current, fetchImpl: fetchImpl || fetch });
          invalidateCache();
          return send(res, 200, { ok: true, briefing });
        }
        if (body.action === 'chat') {
          const result = await askAiAssistant({
            db,
            dataDir,
            question: body.question,
            history: body.history,
            mode: body.mode,
            page: body.page,
            config: current,
            fetchImpl: fetchImpl || fetch,
          });
          return send(res, 200, result);
        }
        const keyVal = String(body.apiKey || '').trim() || current.apiKey;
        const baseUrl = String(body.baseUrl ?? current.baseUrl).trim();
        const model = String(body.model ?? current.model).trim();
        const enabled = body.enabled !== false && body.enabled !== 0;
        writeAiConfig(dataDir, { baseUrl, apiKey: keyVal, model, enabled });
        invalidateCache();
        return send(res, 200, { ok: true, ai: aiPublicStatus(dataDir) });
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/reminders') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        if (body.action === 'dispatch_telegram') {
          const sent = await dispatchDueRemindersToTelegram(dataDir, { fetchImpl: fetchImpl || fetch });
          invalidateCache();
          return send(res, 200, { ok: true, ...sent });
        }
        const resBody = applyReminderAction(dataDir, body, new Date());
        invalidateCache();
        return send(res, 200, resBody);
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/ops') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        if (body.action === 'env_check') {
          const env = await ops.checkEnv();
          invalidateCache();
          return send(res, 200, { ok: true, env, ops: ops.getState() });
        }
        if (body.action === 'sync') {
          const next = ops.triggerSync(body.scope || 'matrix');
          invalidateCache();
          return send(res, 200, { ok: true, ops: next });
        }
        if (body.action === 'autostart') {
          const result = setAutostart(body.enabled === true || body.enabled === 1, { dataDir, port });
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'schedule') {
          const result = saveSyncSchedule({ matrix: body.matrix, benchmark: body.benchmark, team: body.team }, { dataDir, port });
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'checkin') {
          const result = toggleCheckin(db, {
            day: body.day,
            handle: body.handle,
            taskType: body.taskType,
            slotKey: body.slotKey,
            done: body.done !== false && body.done !== 0,
            note: body.note,
          });
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'rescue_decision') {
          const result = applyRescueDecision(db, {
            day: body.day,
            handles: body.handles || (body.handle ? [body.handle] : []),
            decision: body.decision,
          });
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'batch_checkin') {
          const result = batchCheckin(db, {
            day: body.day,
            items: body.items,
            done: body.done !== false && body.done !== 0,
            note: body.note,
          });
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'account_meta') {
          const result = updateAccountOpsMeta(db, dataDir, body.handle, body);
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'sop_save') {
          const result = upsertSopTemplate(dataDir, body.template || body);
          invalidateCache();
          return send(res, 200, { ok: true, ...result });
        }
        if (body.action === 'sop_delete') {
          const result = deleteSopTemplate(dataDir, body.id);
          invalidateCache();
          return send(res, 200, { ok: true, ...result });
        }
        if (body.action === 'sop_reset') {
          const result = resetSopTemplates(dataDir);
          invalidateCache();
          return send(res, 200, { ok: true, ...result });
        }
        if (body.action === 'experiment_add') {
          const result = addExperiment(db, dataDir, body);
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'experiment_verdict') {
          const result = updateExperimentVerdict(db, body.id, { verdict: body.verdict, verdictNote: body.verdictNote });
          invalidateCache();
          return send(res, 200, result);
        }
        if (body.action === 'experiment_delete') {
          const result = deleteExperiment(db, body.id);
          invalidateCache();
          return send(res, 200, result);
        }
        return send(res, 400, { error: '不认识这个运维操作' });
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/team/config') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        const config = writeTeamConfig(dataDir, {
          selfOwnerName: body.selfOwnerName,
          teamDayCap: body.teamDayCap,
          frozenCheckDays: body.frozenCheckDays,
        });
        invalidateCache();
        return send(res, 200, { ok: true, config });
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/team/accounts') {
      const body = await readJson(req, { maxBytes: 1024 * 1024 });
      if (!body) return send(res, 400, { error: '请求格式不对或文件过大（上限 1 MB）' });
      try {
        const cfg = readTeamConfig(dataDir);
        const action = String(body.action || '');
        if (action === 'preview_import') {
          const preview = previewTeamImport(db, body.text || '', { selfOwnerName: cfg.selfOwnerName });
          return send(res, 200, { ok: true, preview });
        }
        if (action === 'commit_import') {
          const result = commitTeamImport(db, body.text || '', { selfOwnerName: cfg.selfOwnerName, by: 'team-import' });
          invalidateCache();
          // 若请求了顺带探活，小批量（<= 10 个）自动异步探活；大批量交给团队轮询采集，避免瞬间打爆本机
          if (body.probe === true && result.createdHandles.length > 0 && result.createdHandles.length <= 10) {
            for (const h of result.createdHandles) {
              try { markChecking(db, h); triggerProbe(h); } catch { /* 忽略单号异常 */ }
            }
          }
          return send(res, 200, { ok: true, result });
        }
        if (action === 'add') {
          const result = addTeamAccount(db, body, { selfOwnerName: cfg.selfOwnerName, by: 'team-page' });
          invalidateCache();
          if (body.probe === true) {
            try { markChecking(db, result.handle); triggerProbe(result.handle); } catch { /* 忽略单号异常 */ }
          }
          return send(res, 200, { ok: true, account: result });
        }
        if (action === 'update') {
          const result = updateTeamAccount(db, body.handle, body, { by: 'team-page' });
          invalidateCache();
          return send(res, 200, { ok: true, account: result });
        }
        if (action === 'batch') {
          const result = batchUpdateTeamAccounts(db, { ...body, action: body.batchAction || 'edit' }, { by: 'team-batch' });
          invalidateCache();
          return send(res, 200, { ok: true, ...result });
        }
        if (action === 'probe') {
          const targetRow = db.prepare('SELECT handle, list, status FROM watchlist WHERE handle=? COLLATE NOCASE').get(body.handle);
          if (!targetRow || targetRow.status === 'removed' || targetRow.list === 'benchmark') {
            throw new Error('团队名单里没有这个账号');
          }
          const checked = markChecking(db, targetRow.handle);
          triggerProbe(checked.handle);
          invalidateCache();
          return send(res, 200, { ok: true, ...checked });
        }
        return send(res, 400, { error: '不支持的团队名单操作' });
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/observers') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        const action = String(body.action || 'upsert');
        if (action === 'upsert') {
          const pool = upsertObserver(dataDir, body);
          invalidateCache();
          return send(res, 200, { ok: true, pool });
        }
        if (action === 'remove') {
          const pool = removeObserver(dataDir, body.id);
          invalidateCache();
          return send(res, 200, { ok: true, pool });
        }
        if (action === 'reset_cooldown') {
          const pool = resetObserverCooldown(dataDir, body.id);
          invalidateCache();
          return send(res, 200, { ok: true, pool });
        }
        if (action === 'test') {
          const result = await testObserver({
            dataDir,
            id: body.id,
            twitterBin,
            runner: envRunner || defaultEnvRunner,
          });
          invalidateCache();
          return send(res, 200, result);
        }
        if (action === 'browser_login_start') {
          const login = await observerLogin.start({
            dataDir,
            label: body.label,
            proxy: body.proxy,
            onCaptured: invalidateCache,
          });
          return send(res, 200, { ok: true, login });
        }
        if (action === 'browser_login_cancel') {
          const login = observerLogin.cancel();
          return send(res, 200, { ok: true, login });
        }
        return send(res, 400, { error: '不支持的观察号池操作' });
      } catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method !== 'GET') {
      req.resume();
      return send(res, 405, { error: '没有这个写操作' });
    }
    req.resume();
    if (url.pathname === '/api/health') return send(res, 200, { ok: true, product: 'x-matrix-monitor', empty: true });
    if (url.pathname === '/api/observers/login-status') {
      return send(res, 200, {
        ok: true,
        login: observerLogin.getState(),
        observers: listObserversPublic(dataDir, new Date()),
      }, 'application/json; charset=utf-8', {}, req);
    }
    if (url.pathname === '/api/status') {
      const opsState = ops.getState();
      const teamProbe = { active: probing.size > 0, seq: probeDoneSeq };
      const obsLoginState = observerLogin.getState();
      const fp = `${dataFingerprint(dataDir, opsState, cacheEpoch)}|p:${teamProbe.active ? 1 : 0}:${teamProbe.seq}|ol:${obsLoginState.state}:${obsLoginState.finishedAt || ''}`;
      if (statusCache.fp !== fp || !statusCache.raw) {
        const jsonBuf = Buffer.from(JSON.stringify(statusBody(dataDir, db, opsState, teamProbe, obsLoginState)), 'utf8');
        statusCache = { fp, raw: jsonBuf, gz: null };
      }
      if (acceptsGzip(req) && statusCache.raw.length > 2048) {
        if (!statusCache.gz) statusCache.gz = zlib.gzipSync(statusCache.raw, { level: 6 });
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'gzip', vary: 'Accept-Encoding', ...SECURITY });
        res.end(statusCache.gz);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY });
      res.end(statusCache.raw);
      return;
    }
    if (url.pathname === '/api/post') {
      const id = url.searchParams.get('id') || '';
      const detail = loadPostDetail(db, id, new Date());
      if (!detail) return send(res, 404, { error: '找不到这条推文' });
      return send(res, 200, { post: detail }, 'application/json; charset=utf-8', {}, req);
    }
    if (url.pathname === '/api/calendar') {
      const month = url.searchParams.get('month') || shanghaiDate(new Date()).slice(0, 7);
      try {
        return send(res, 200, { month, posts: loadCalendarMonth(db, month) }, 'application/json; charset=utf-8', {}, req);
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
    }
    if (url.pathname === '/api/reports') {
      const now = new Date();
      if (url.searchParams.get('rebuild') === '1') {
        rebuildReports(db, now);
        invalidateCache();
      }
      return send(res, 200, { reports: loadStoredReports(db, now) }, 'application/json; charset=utf-8', {}, req);
    }
    if (url.pathname === '/api/diagnostics') {
      const text = buildDiagnosticsReport({ db, dataDir, opsState: ops.getState(), now: new Date() });
      return send(res, 200, { generatedAt: new Date().toISOString(), text }, 'application/json; charset=utf-8', {}, req);
    }
    if (url.pathname === '/api/ops/workbench') {
      try {
        const now = new Date();
        const seed = url.searchParams.get('seed') || '';
        const cacheKey = `${dataFingerprint(dataDir, ops.getState(), cacheEpoch)}|${shanghaiDate(now)}|${shanghaiTimeHM(now)}|${seed}`;
        if (opsWbCache.key !== cacheKey || !opsWbCache.raw) {
          const wb = buildOpsWorkbench(db, dataDir, { now, seed, autoDetectShifts: true });
          opsWbCache = { key: cacheKey, raw: Buffer.from(JSON.stringify(wb), 'utf8'), gz: null };
        }
        if (acceptsGzip(req) && opsWbCache.raw.length > 2048) {
          if (!opsWbCache.gz) opsWbCache.gz = zlib.gzipSync(opsWbCache.raw, { level: 6 });
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'gzip', vary: 'Accept-Encoding', ...SECURITY });
          res.end(opsWbCache.gz);
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY });
        res.end(opsWbCache.raw);
        return;
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
    }
    if (url.pathname === '/api/ops/export-playbook') {
      try {
        const now = new Date();
        const wb = buildOpsWorkbench(db, dataDir, { now, autoDetectShifts: false });
        const markdown = renderPlaybookMarkdown(wb);
        const filename = `x-matrix-ops-playbook-${wb.today}.md`;
        if (url.searchParams.get('download') === '1') {
          return send(res, 200, markdown, 'text/markdown; charset=utf-8', {
            'content-disposition': `attachment; filename="${filename}"`,
          }, req);
        }
        return send(res, 200, { today: wb.today, filename, markdown }, 'application/json; charset=utf-8', {}, req);
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
    }
    if (url.pathname === '/api/team/config') {
      const now = new Date();
      return send(res, 200, {
        config: readTeamConfig(dataDir),
        observers: listObserversPublic(dataDir, now),
        ops: ops.getState(),
      }, 'application/json; charset=utf-8', {}, req);
    }
    if (url.pathname === '/api/team/overview') {
      const viewerOwner = viewerOwnerOf(req);
      return sendCachedTeamJson(req, res, viewerOwner, url, () => {
        const now = new Date();
        const cfg = readTeamConfig(dataDir);
        const range = url.searchParams.get('range') || 'this_week';
        return {
          config: cfg,
          viewerOwner,
          ...loadTeamOverview(db, { selfOwnerName: viewerOwner, range, now }),
        };
      });
    }
    if (url.pathname === '/api/team/weekly') {
      const viewerOwner = viewerOwnerOf(req);
      return sendCachedTeamJson(req, res, viewerOwner, url, () => {
        const now = new Date();
        const cfg = readTeamConfig(dataDir);
        const weekStart = url.searchParams.get('week') || '';
        const mode = url.searchParams.get('mode') || 'last_full';
        return {
          config: cfg,
          viewerOwner,
          ...loadTeamWeeklyReport(db, { selfOwnerName: viewerOwner, weekStart, mode, now }),
        };
      });
    }
    if (url.pathname === '/api/team/rankings') {
      const viewerOwner = viewerOwnerOf(req);
      return sendCachedTeamJson(req, res, viewerOwner, url, () => {
        const now = new Date();
        const cfg = readTeamConfig(dataDir);
        const periodKind = url.searchParams.get('period') || 'week';
        const periodKey = url.searchParams.get('key') || '';
        const metric = url.searchParams.get('metric') || 'impressions';
        const accountType = url.searchParams.get('accountType') || '';
        return {
          config: cfg,
          viewerOwner,
          ...loadTeamRankings(db, { selfOwnerName: viewerOwner, periodKind, periodKey, metric, accountType, now }),
        };
      });
    }
    if (url.pathname === '/api/team/member') {
      const viewerOwner = viewerOwnerOf(req);
      const owner = (url.searchParams.get('owner') || '').trim();
      if (!owner) return send(res, 400, { error: '请提供成员名称 owner' });
      return sendCachedTeamJson(req, res, viewerOwner, url, () => {
        const now = new Date();
        const cfg = readTeamConfig(dataDir);
        const range = url.searchParams.get('range') || 'this_week';
        const weekStart = url.searchParams.get('week') || '';
        const monthKey = url.searchParams.get('month') || '';
        const detail = loadTeamMemberDetail(db, {
          selfOwnerName: viewerOwner,
          owner,
          range,
          weekStart,
          monthKey,
          now,
        });
        if (!detail) return { __httpStatus: 404, body: { error: `找不到团队成员「${owner}」` } };
        return { config: cfg, viewerOwner, ...detail };
      });
    }
    if (url.pathname === '/api/team/account-posts') {
      const viewerOwner = viewerOwnerOf(req);
      const handle = (url.searchParams.get('handle') || '').trim();
      if (!handle) return send(res, 400, { error: '请提供账号 handle' });
      return sendCachedTeamJson(req, res, viewerOwner, url, () => {
        const now = new Date();
        const cfg = readTeamConfig(dataDir);
        const range = url.searchParams.get('range') || 'this_week';
        const weekStart = url.searchParams.get('week') || '';
        const monthKey = url.searchParams.get('month') || '';
        const sort = url.searchParams.get('sort') || 'time';
        const limit = Number(url.searchParams.get('limit') || 100);
        const detail = loadTeamAccountPosts(db, {
          selfOwnerName: viewerOwner,
          handle,
          range,
          weekStart,
          monthKey,
          sort,
          limit,
          now,
        });
        if (!detail) return { __httpStatus: 404, body: { error: `找不到团队账号 @${handle.replace(/^@+/, '')}` } };
        return { config: cfg, viewerOwner, ...detail };
      });
    }
    if (url.pathname === '/api/team/health') {
      const viewerOwner = viewerOwnerOf(req);
      return sendCachedTeamJson(req, res, viewerOwner, url, () => {
        const cfg = readTeamConfig(dataDir);
        const owner = url.searchParams.get('owner') || '';
        const accountType = url.searchParams.get('accountType') || '';
        return {
          config: cfg,
          viewerOwner,
          ...loadTeamHealthDetail(db, { selfOwnerName: viewerOwner, owner, accountType }),
        };
      });
    }
    if (url.pathname === '/api/team/accounts') {
      const viewerOwner = viewerOwnerOf(req);
      return sendCachedTeamJson(req, res, viewerOwner, url, () => {
        const cfg = readTeamConfig(dataDir);
        return {
          config: cfg,
          viewerOwner,
          ...listTeamAccounts(db, {
            selfOwnerName: viewerOwner,
            owner: url.searchParams.get('owner') || '',
            accountType: url.searchParams.get('accountType') || '',
            health: url.searchParams.get('health') || 'all',
            search: url.searchParams.get('search') || '',
            page: Number(url.searchParams.get('page') || 1),
            pageSize: Number(url.searchParams.get('pageSize') || 50),
          }),
        };
      });
    }
    if (url.pathname === '/api/team/template.csv') {
      return send(res, 200, teamTemplateCsv(), 'text/csv; charset=utf-8', {
        'content-disposition': 'attachment; filename="team-accounts-template.csv"',
      }, req);
    }
    if (url.pathname === '/api/team/export.csv') {
      const viewerOwner = viewerOwnerOf(req);
      const csv = exportTeamAccountsCsv(db, {
        selfOwnerName: viewerOwner,
        owner: url.searchParams.get('owner') || '',
        accountType: url.searchParams.get('accountType') || '',
        health: url.searchParams.get('health') || 'all',
        search: url.searchParams.get('search') || '',
      });
      return send(res, 200, csv, 'text/csv; charset=utf-8', {
        'content-disposition': `attachment; filename="team-accounts-${shanghaiDate(new Date())}.csv"`,
      }, req);
    }
    if (url.pathname === '/manifest.webmanifest') return send(res, 200, manifest(), 'application/manifest+json');
    const file = STATIC_FILES[url.pathname];
    if (file) {
      const full = path.join(appRoot, file[0]);
      if (!full.startsWith(appRoot + path.sep) || !fs.existsSync(full)) return send(res, 404, '');
      const st = fs.statSync(full);
      let entry = staticCache.get(full);
      if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
        const raw = fs.readFileSync(full);
        const compressible = !/^font\/|^image\/png/.test(file[1]);
        entry = { mtimeMs: st.mtimeMs, size: st.size, raw, gz: compressible && raw.length > 2048 ? zlib.gzipSync(raw, { level: 6 }) : null };
        staticCache.set(full, entry);
      }
      const cacheHdr = /^font\//.test(file[1]) ? { 'cache-control': 'public, max-age=31536000, immutable' } : {};
      if (entry.gz && acceptsGzip(req)) {
        res.writeHead(200, { 'content-type': file[1], 'content-encoding': 'gzip', vary: 'Accept-Encoding', ...cacheHdr, ...SECURITY });
        res.end(entry.gz);
        return;
      }
      res.writeHead(200, { 'content-type': file[1], ...cacheHdr, ...SECURITY });
      res.end(entry.raw);
      return;
    }
    if (url.pathname === '/') return send(res, 200, fs.readFileSync(path.join(appRoot, 'web/index.html')), 'text/html; charset=utf-8', {}, req);
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: '没有这个接口' });
    return send(res, 404, '<!doctype html><meta charset="utf-8"><title>没有这一页</title><p>没有这一页。</p>', 'text/html; charset=utf-8');
  };
  handle.invalidateCache = invalidateCache;
  handle.cleanup = () => observerLogin.cancel({ forceSync: true });
  return handle;
}

export async function startServer(options = {}) {
  const cfg = resolveConfig(options);
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const key = ensureAccessKey(cfg.dataDir);
  const dbPath = path.join(cfg.dataDir, 'monitor.db');
  const existed = fs.existsSync(dbPath);
  const db = openDatabase(dbPath);
  if (options.seed) seedIfNew(db, cfg.dataDir, existed);
  try { syncWatchlist(db, cfg.dataDir); } catch { /* 名单文件还没准备好时先跳过 */ }
  const keepBackup = () => { try { backupDatabase(db, cfg.dataDir, { keep: cfg.backupKeep }); } catch { /* 下一轮再备 */ } };
  keepBackup();
  const handler = createHandler({
    appRoot: cfg.appRoot,
    dataDir: cfg.dataDir,
    key,
    db,
    twitterBin: cfg.twitterBin,
    allowedHosts: cfg.allowedHosts,
    probeRunner: options.probeRunner,
    envRunner: options.envRunner,
    fetchImpl: options.fetchImpl,
  });
  const timer = setInterval(() => {
    try { syncWatchlist(db, cfg.dataDir); handler.invalidateCache?.(); } catch { /* 下一分钟再试 */ }
    keepBackup();
  }, 60000);
  timer.unref?.();
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((error) => {
      try { send(res, 500, { error: '服务内部出错' }); } catch { /* 连接已经结束 */ }
      console.error(error.message);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, resolve);
  });
  const address = server.address();
  const port = address.port;
  const pidFile = path.join(cfg.dataDir, 'server.pid');
  fs.writeFileSync(pidFile, `${process.pid}\n`, { mode: 0o600 });
  server.on('close', () => {
    clearInterval(timer);
    try { handler.cleanup?.(); } catch { /* 忽略清理异常 */ }
    try { if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.rmSync(pidFile, { force: true }); } catch { /* 已经清掉 */ }
    try { db.close(); } catch { /* 已经关闭 */ }
  });
  return { server, port, host: cfg.host, key, dataDir: cfg.dataDir, db };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const started = await startServer({ seed: true });
    console.log(`X 矩阵数据监控  http://${started.host}:${started.port}/`);
    console.log(`密钥文件  ${path.join(started.dataDir, 'access.key')}`);
    const shutdown = () => started.server.close(() => process.exit(0));
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
