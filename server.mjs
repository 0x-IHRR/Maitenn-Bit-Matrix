// 只读空页面。没有发帖、点赞、关注、评论、转发或私信的接口。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSafeDataDir, ensureLayout, resolveConfig } from './lib/config.mjs';
import { openDatabase } from './lib/db.mjs';
import { COOKIE_NAME, cookieHeader, ensureAccessKey, keyEqual, readCookie } from './lib/auth.mjs';
import { requestAllowed } from './lib/guard.mjs';
import { readTunnel } from './lib/tunnel.mjs';
import { readBriefing } from './lib/insights.mjs';
import { loadAccountAnalytics, loadMatrixBundle, loadPosts } from './lib/matrix-query.mjs';
import { loadStoredReports, rebuildReports } from './lib/reports.mjs';
import { backupDatabase } from './lib/backup.mjs';
import { LIMITS } from './lib/plan.mjs';
import { shanghaiDate } from './lib/dates.mjs';
import { healthIssues } from './lib/review.mjs';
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
  '/static/mt.js': ['web/mt.js', 'text/javascript; charset=utf-8'],
  '/static/editorial.js': ['web/editorial.js', 'text/javascript; charset=utf-8'],
  '/static/app.js': ['web/app.js', 'text/javascript; charset=utf-8'],
  '/static/metrics.js': ['web/metrics.js', 'text/javascript; charset=utf-8'],
  '/static/icon-180.png': ['web/icon-180.png', 'image/png'],
  '/static/icon-512.png': ['web/icon-512.png', 'image/png'],
  '/static/x.svg': ['web/logos/x.svg', 'image/svg+xml'],
};

function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  const payload = Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': type, ...SECURITY, ...extra });
  res.end(payload);
}

function statusBody(dataDir, db) {
  const tunnel = readTunnel(dataDir);
  const now = new Date();
  const posts = loadPosts(db, now);
  const matrixViews = loadMatrixBundle(db, now, posts);
  const matrix = matrixViews['7d'].rows;
  const listed = db.prepare('SELECT handle, list, "group" AS group_name, display_name, enabled, note, status, status_detail, last_ok_at FROM watchlist ORDER BY list, handle').all();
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
    runs: db.prepare('SELECT run_id, source, lists, status, started_at, finished_at, calls, posts_kept, accounts_ok, accounts_failed, quota_day_left, note, slot FROM runs ORDER BY started_at DESC LIMIT 8').all(),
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
    })),
    matrix,
    matrixViews,
    accountAnalytics: loadAccountAnalytics(db, now, posts),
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
  const runs = db.prepare(`SELECT calls, started_at, status FROM runs`).all();
  const used = runs.filter(run => run.started_at && shanghaiDate(run.started_at) === day && ['ok', 'partial'].includes(run.status)).reduce((sum, run) => sum + (run.calls || 0), 0);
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

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 20000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { resolve(null); }
    });
    req.on('error', reject);
  });
}

export function createHandler({ appRoot, dataDir, key, db, twitterBin = 'twitter', probeRunner }) {
  const probing = new Set();
  const triggerProbe = (handle) => {
    const keyLower = String(handle || '').toLowerCase();
    if (!keyLower || probing.has(keyLower)) return;
    probing.add(keyLower);
    const opts = { db, handle, twitterBin };
    if (probeRunner) opts.runner = probeRunner;
    Promise.resolve()
      .then(() => probeAccount(opts))
      .catch((error) => {
        try {
          db.prepare(`UPDATE watchlist SET status='error', status_detail=?, updated_at=?, updated_by='probe' WHERE handle=? COLLATE NOCASE`)
            .run(`检测异常：${String(error?.message || error).slice(0, 120)}`, new Date().toISOString(), handle);
        } catch { /* 数据库已关闭时忽略 */ }
      })
      .finally(() => probing.delete(keyLower));
  };
  return async function handle(req, res) {
    const port = req.socket.localPort;
    const tunnel = readTunnel(dataDir);
    const allowed = requestAllowed(req, { port, tunnelHostname: tunnel.hostname });
    if (!allowed.ok) return send(res, allowed.status, { error: allowed.error });
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const cookieOk = keyEqual(readCookie(req.headers.cookie, COOKIE_NAME), key);
    const queryKey = url.searchParams.get('key');
    const queryOk = queryKey != null && keyEqual(queryKey, key);
    if (!cookieOk) {
      if (queryOk) {
        const secure = Boolean(tunnel.hostname) && (allowed.host === tunnel.hostname || allowed.host === `${tunnel.hostname}:443`);
        return send(res, 302, '', 'text/plain; charset=utf-8', {
          'set-cookie': cookieHeader(key, { secure }),
          location: url.pathname || '/',
        });
      }
      if (url.pathname.startsWith('/api/')) return send(res, 401, { error: '需要访问口令' });
      return send(res, 401, REJECT_HTML, 'text/html; charset=utf-8');
    }
    if (req.method === 'POST' && url.pathname === '/api/watchlist') {
      const body = await readJson(req);
      if (!body) return send(res, 400, { error: '请求格式不对' });
      try {
        const result = applyWatchAction(db, dataDir, body);
        if ((body.action === 'add' && body.probe === true) || body.action === 'probe') {
          if (body.action === 'add') markChecking(db, result.handle);
          triggerProbe(result.handle);
          return send(res, 200, { ...result, status: 'checking' });
        }
        return send(res, 200, result);
      }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (req.method !== 'GET') {
      req.resume();
      return send(res, 405, { error: '没有这个写操作' });
    }
    req.resume();
    if (url.pathname === '/api/health') return send(res, 200, { ok: true, product: 'x-matrix-monitor', empty: true });
    if (url.pathname === '/api/status') return send(res, 200, statusBody(dataDir, db));
    if (url.pathname === '/api/reports') {
      const now = new Date();
      if (url.searchParams.get('rebuild') === '1') rebuildReports(db, now);
      return send(res, 200, { reports: loadStoredReports(db, now) });
    }
    if (url.pathname === '/manifest.webmanifest') return send(res, 200, manifest(), 'application/manifest+json');
    const file = STATIC_FILES[url.pathname];
    if (file) {
      const full = path.join(appRoot, file[0]);
      if (!full.startsWith(appRoot + path.sep) || !fs.existsSync(full)) return send(res, 404, '');
      return send(res, 200, fs.readFileSync(full), file[1]);
    }
    if (url.pathname === '/') return send(res, 200, fs.readFileSync(path.join(appRoot, 'web/index.html')), 'text/html; charset=utf-8');
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: '没有这个接口' });
    return send(res, 404, '<!doctype html><meta charset="utf-8"><title>没有这一页</title><p>没有这一页。</p>', 'text/html; charset=utf-8');
  };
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
  const timer = setInterval(() => {
    try { syncWatchlist(db, cfg.dataDir); } catch { /* 下一分钟再试 */ }
    keepBackup();
  }, 60000);
  timer.unref?.();
  const handler = createHandler({ appRoot: cfg.appRoot, dataDir: cfg.dataDir, key, db, twitterBin: cfg.twitterBin, probeRunner: options.probeRunner });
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
