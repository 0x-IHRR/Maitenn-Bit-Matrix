import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { executeTool, TOOL_DEFS } from '../lib/mcp-tools.mjs';

const root = path.resolve(import.meta.dirname, '..');

test('MCP 8 个工具均能正确读取矩阵/对标/热力图/排期/运营工作台并写入运营建议', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-mcp-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-03T15:00:00Z');
  try {
    assert.equal(TOOL_DEFS.length, 8);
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
    assert.equal(detail.opsDiagnosis.handle, 'm1');
    assert.equal(detail.opsDiagnosis.stage, 'recovering');

    const wb = await executeTool('get_ops_workbench', {}, { db, dataDir: dir, now });
    assert.equal(wb.counts.totalAccounts, 1);
    assert.equal(wb.rescueQueue.length, 1);
    const wbMd = await executeTool('get_ops_workbench', { format: 'markdown' }, { db, dataDir: dir, now });
    assert.match(wbMd.markdown, /SOP 策略对照/);

    const heat = await executeTool('get_posting_heatmap', { scope: 'benchmark', lang: 'zh' }, { db, dataDir: dir, now });
    assert.equal(heat.hours24.weekday[22].medianViews, 50000);
    assert.equal(heat.hours24.weekday[22].confidence, 'low');
    assert.equal(Array.isArray(heat.hours24.hotWindows.weekday), true);
    assert.equal(Array.isArray(heat.hours24.avoidHours), true);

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
    assert.equal(responses[1].result.tools.length, 8);
    assert.equal(responses[2].id, 3);
    const payload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(payload.range, '30d');
    assert.deepEqual(payload.accounts, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('plan_matrix_schedule 在 10 账号矩阵下严格满足错峰间隔、撞车审计、风险隔离与冷却期约束', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-mcp-plan-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-04T05:00:00Z'); // 上海 13:00
  try {
    const addWatch = db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, search_visible, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'test')`);
    const addAcctSnap = db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES (?, 'r1', 'A', ?, ?, ?)`);
    const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, ?, 'original', ?, ?, ?, ?, ?)`);
    const addPostSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'r1', 'A', ?, ?, ?, ?, ?, 0, ?)`);

    // 8 个健康矩阵号 + 1 个搜索不可见风险号 + 1 个暂搁号 + 1 个对标号
    for (let i = 1; i <= 8; i++) {
      const h = `m${i}`;
      addWatch.run(h, 'matrix', i <= 4 ? '短剧' : '真人', `矩阵${i}`, 1, 'ok', 1, now.toISOString());
      addAcctSnap.run(h, now.toISOString(), 1000 + i * 100, 'ok');
    }
    addWatch.run('m_risk', 'matrix', '短剧', '风险号', 1, 'ok', 0, now.toISOString());
    addAcctSnap.run('m_risk', now.toISOString(), 1200, 'ok');
    addWatch.run('m_paused', 'matrix', '短剧', '暂搁号', 0, 'paused', 1, now.toISOString());
    addAcctSnap.run('m_paused', now.toISOString(), 900, 'paused');
    addWatch.run('b_ref', 'benchmark', '对标', '外部对标', 1, 'ok', 1, now.toISOString());
    addAcctSnap.run('b_ref', now.toISOString(), 50000, 'ok');

    // 制造热力数据（上海 08:00 与 20:00 高曝光）以及 m1 和 m2 在 10 分钟内的跨号撞车
    addPost.run('c1', 'm1', '2026-12-03T00:05:00Z', '早间热帖1', 'https://x.com/m1/status/c1', now.toISOString(), now.toISOString());
    addPostSnap.run('c1', now.toISOString(), 32000, 400, 30, 5, 180);
    addPost.run('c2', 'm2', '2026-12-03T00:15:00Z', '早间撞车帖2', 'https://x.com/m2/status/c2', now.toISOString(), now.toISOString());
    addPostSnap.run('c2', now.toISOString(), 28000, 350, 25, 4, 150);
    addPost.run('c3', 'm3', '2026-12-02T12:10:00Z', '晚间热帖3', 'https://x.com/m3/status/c3', now.toISOString(), now.toISOString());
    addPostSnap.run('c3', now.toISOString(), 40000, 500, 40, 8, 260);

    const plan = await executeTool('plan_matrix_schedule', {
      days: 7,
      postsPerAccountPerDay: 1,
      minGapMinutes: 45,
      collisionMinutes: 30,
      maxInteractionsPerAccountPerWeek: 2,
      pairCooldownDays: 4,
      seed: 'unit-test-seed',
    }, { db, dataDir: dir, now });

    // 1. 账号分组与风险隔离校验
    assert.equal(plan.readOnlyAdvisory, true);
    assert.equal(plan.accounts.activeForPostingCount, 9); // 8 健康 + 1 风险号（排除暂搁和对标）
    assert.equal(plan.accounts.eligibleForInteractionCount, 8); // 风险号已从互动池隔离
    assert.equal(plan.accounts.eligibleForInteraction.some(a => a.handle === 'm_risk'), false);
    assert.equal(plan.accounts.activeForPosting.some(a => a.handle === 'm_paused' || a.handle === 'b_ref'), false);

    // 2. 历史撞车审计准确抓出 m1 & m2（间隔 10 分钟 <= 30 分钟）
    assert.equal(plan.collisionAudit.totalCollisions, 1);
    assert.equal(plan.collisionAudit.events[0].gapMinutes, 10);

    // 3. 7 天错峰排期硬约束：每天 9 条，相邻间隔 >= 45 分钟，且避开机械整点 :00 / :30
    assert.equal(plan.postingPlan.length, 7);
    for (const day of plan.postingPlan) {
      assert.equal(day.slots.length, 9);
      for (let i = 0; i < day.slots.length; i++) {
        const s = day.slots[i];
        const mm = Number(s.recommendedTime.split(':')[1]);
        assert.notEqual(mm, 0, '不应落在 :00 整点');
        assert.notEqual(mm, 30, '不应落在 :30 半点');
        if (i > 0) {
          assert.equal(s.gapFromPrevMinutes >= 45, true, `跨号错峰间隔不足 45 分钟：${s.gapFromPrevMinutes}`);
        }
      }
    }

    // 4. 低频防关联互动约束：无风险号、单号每周 <= 2、同对冷却 >= 4 天、同日无重复参与
    const events = plan.interactionPlan.events;
    assert.equal(events.length >= 1, true);
    const countByHandle = new Map();
    const pairDayMap = new Map();
    const usedByDate = new Map();
    for (const ev of events) {
      assert.notEqual(ev.actor.handle, 'm_risk');
      assert.notEqual(ev.target.handle, 'm_risk');
      assert.notEqual(ev.actor.handle, ev.target.handle);
      assert.equal(ev.oneWayOnly, true);
      assert.equal(ev.suggestedDelayMinutes >= 28, true);

      const used = usedByDate.get(ev.date) || new Set();
      assert.equal(used.has(ev.actor.handle), false, '同日不重复参与互动');
      assert.equal(used.has(ev.target.handle), false, '同日不重复被互动或双向互评');
      used.add(ev.actor.handle);
      used.add(ev.target.handle);
      usedByDate.set(ev.date, used);

      countByHandle.set(ev.actor.handle, (countByHandle.get(ev.actor.handle) || 0) + 1);
      countByHandle.set(ev.target.handle, (countByHandle.get(ev.target.handle) || 0) + 1);

      const pk = ev.actor.handle < ev.target.handle ? `${ev.actor.handle}|${ev.target.handle}` : `${ev.target.handle}|${ev.actor.handle}`;
      const dayNum = Math.round(Date.parse(`${ev.date}T00:00:00Z`) / 86400e3);
      if (pairDayMap.has(pk)) {
        assert.equal(dayNum - pairDayMap.get(pk) >= 4, true, '同一对账号冷却期不足 4 天');
      }
      pairDayMap.set(pk, dayNum);
    }
    for (const [h, cnt] of countByHandle) {
      assert.equal(cnt <= 2, true, `账号 ${h} 周互动次数超限：${cnt}`);
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
