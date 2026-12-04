import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { executeTool, TOOL_DEFS } from '../lib/mcp-tools.mjs';

const root = path.resolve(import.meta.dirname, '..');

test('MCP 6 个工具均能正确读取矩阵/对标/热力图并写入首页运营建议', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-mcp-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-03T15:00:00Z');
  try {
    assert.equal(TOOL_DEFS.length, 6);
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, search_visible, updated_at, updated_by) VALUES ('m1', 'matrix', '短剧', '越界短剧', 1, 'ok', 0, ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, search_visible, updated_at, updated_by) VALUES ('b1', 'benchmark', '对标', '爱南', 1, 'ok', 1, ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('m1', 'r1', 'A', ?, 1075, 'ok')`).run(now.toISOString());
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('b1', 'r1', 'A', ?, 4959, 'ok')`).run(now.toISOString());

    const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?,?, 'original', ?, ?, ?, ?, ?)`);
    const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'r1', 'A', ?, ?, ?, ?, ?, 0, ?)`);
    addPost.run('p1', 'm1', '2026-12-02T12:00:00Z', '短剧 EP1', 'https://x.com/m1/status/p1', now.toISOString(), now.toISOString());
    addSnap.run('p1', now.toISOString(), 20000, 300, 20, 2, 100);
    addPost.run('p2', 'b1', '2026-12-02T14:00:00Z', '来评论一下 #短剧', 'https://x.com/b1/status/p2', now.toISOString(), now.toISOString());
    addSnap.run('p2', now.toISOString(), 50000, 1000, 80, 10, 800);

    // 默认严格隔离：get_matrix_overview 默认只返回矩阵账号，不含对标号
    const overview = await executeTool('get_matrix_overview', { range: '30d' }, { db, dataDir: dir, now });
    assert.equal(overview.list, 'matrix');
    assert.equal(overview.accounts.length, 1);
    assert.equal(overview.accounts[0].handle, 'm1');
    assert.equal(overview.summary.posts, 1);
    assert.equal(Boolean(overview.summary.mom), true);

    // 显式传 list='benchmark' 才返回对标号
    const benchOverview = await executeTool('get_matrix_overview', { range: '30d', list: 'benchmark' }, { db, dataDir: dir, now });
    assert.equal(benchOverview.accounts.length, 1);
    assert.equal(benchOverview.accounts[0].handle, 'b1');

    const detail = await executeTool('get_account_detail', { handle: '越界短剧' }, { db, dataDir: dir, now });
    assert.equal(detail.account.handle, 'm1');
    assert.equal(detail.posts.length, 1);
    assert.equal(detail.account.bookmarkPermille, 5);

    const heat = await executeTool('get_posting_heatmap', { scope: 'benchmark', lang: 'zh' }, { db, dataDir: dir, now });
    assert.equal(heat.hours24.weekday[22].medianViews, 50000);

    const cmp = await executeTool('compare_benchmarks', { topPostsLimit: 5 }, { db, dataDir: dir, now });
    assert.equal(cmp.matrixAccounts.length, 1);
    assert.equal(cmp.benchmarkAccounts.length, 1);
    assert.equal(cmp.benchmarkTopPosts[0].handle, 'b1');

    const anom = await executeTool('get_anomalies_and_reports', { reportKind: 'week' }, { db, dataDir: dir, now });
    assert.equal(anom.flaggedAccounts.length, 1);
    assert.equal(anom.flaggedAccounts[0].handle, 'm1');

    const saved = await executeTool('save_briefing', {
      date: '2026-12-04',
      headline: '主力号稳步放量，测试晚间时段',
      do_more: ['18-22点发主线剧集'],
      do_less: ['高敏标签堆砌'],
      watch: ['越界短剧'],
    }, { db, dataDir: dir, now });
    assert.equal(saved.ok, true);
    assert.equal(saved.briefing.headline, '主力号稳步放量，测试晚间时段');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mcp.mjs stdio JSON-RPC 端到端协议握手与工具调用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-mcp-stdio-'));
  try {
    const child = spawn(process.execPath, [path.join(root, 'mcp.mjs')], {
      cwd: root,
      env: { ...process.env, XM_DATA_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const responses = [];
    let buffer = '';
    const done = new Promise((resolve, reject) => {
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          responses.push(JSON.parse(line));
          if (responses.length >= 3) resolve();
        }
      });
      child.on('error', reject);
      setTimeout(() => reject(new Error('MCP stdio timeout')), 5000).unref();
    });

    const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_matrix_overview', arguments: { range: '30d' } } });

    await done;
    child.kill('SIGTERM');

    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, 'x-matrix-monitor');
    assert.equal(responses[1].id, 2);
    assert.equal(responses[1].result.tools.length, 6);
    assert.equal(responses[2].id, 3);
    const payload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(payload.range, '30d');
    assert.deepEqual(payload.accounts, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
