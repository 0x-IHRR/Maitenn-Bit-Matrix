import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { executeTeamTool, TEAM_TOOL_DEFS } from '../lib/mcp-team-tools.mjs';
import { executeTool as executePersonalTool } from '../lib/mcp-tools.mjs';
import { loadTeamDemo } from '../lib/team-demo.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-team-mcp-'));
}

test('团队独立 MCP 5 个只读工具精准返回总览/周报/排行/成员详情/健康归因，且与个人 MCP 严格隔离不串数据', async () => {
  const dir = tempDir();
  const now = new Date('2026-12-05T10:00:00+08:00');
  loadTeamDemo(dir, now);
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    // 额外插入 1 个千万级个人对标号，验证团队 MCP 绝不混入对标，个人 MCP 绝不混入队友
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, in_team, updated_at, updated_by) VALUES ('bench_iso', 'benchmark', '对标', '外部对标', 1, 'ok', 0, ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('p_bi', 'bench_iso', 'original', '2026-12-01T06:00:00Z', '对标千万帖', 'https://x.com/bench_iso/status/1', ?, ?)`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES ('p_bi', 'r', 'A', ?, 9999999, 1000)`).run(now.toISOString());

    assert.equal(TEAM_TOOL_DEFS.length, 5);

    // 1. get_team_overview
    const ov = await executeTeamTool('get_team_overview', { range: 'last_week', accountLimit: 5 }, { db, dataDir: dir, now });
    assert.equal(ov.scope, 'team');
    assert.equal(ov.summary.totalAccounts, 27);
    assert.equal(ov.topAccounts.length, 5);
    assert.ok(ov.summary.impressions < 9000000); // 绝未混入 999 万对标号

    // 2. get_team_weekly_report
    const wk = await executeTeamTool('get_team_weekly_report', { mode: 'last_full' }, { db, dataDir: dir, now });
    assert.equal(wk.window.from, '2026-11-28');
    assert.equal(wk.window.to, '2026-12-04');
    assert.equal(wk.inventory.frozen, 3);
    assert.equal(wk.byOwner.length, 7);

    // 3. get_team_rankings
    const rk = await executeTeamTool('get_team_rankings', { periodKind: 'week', metric: 'impressions', accountType: '短剧', topN: 3 }, { db, dataDir: dir, now });
    assert.equal(rk.accountRanking.length, 3);
    assert.equal(rk.accountRanking.every(a => a.accountType === '短剧'), true);

    // 4. get_team_member_detail（正常含冻结率/涨粉拆解 + 查无此人友好提示）
    const mem = await executeTeamTool('get_team_member_detail', { owner: '苏晴', mode: 'last_full' }, { db, dataDir: dir, now });
    assert.equal(mem.owner, '苏晴');
    assert.equal(mem.accounts.length, 4); // 上周窗口不含本周新增的 demo_su_s2
    const dramaType = mem.byAccountType.find(t => t.accountType === '短剧');
    assert.equal(dramaType.frozenRate, 33.3);
    assert.equal(dramaType.followerGrowth, 2240);
    await assert.rejects(
      () => executeTeamTool('get_team_member_detail', { owner: '不存在的人' }, { db, dataDir: dir, now }),
      /找不到成员.*当前团队成员有/,
    );

    // 5. get_team_account_health（筛选后 totalManaged / frozenRate / ownerSummary / typeSummary 严格同口径）
    const hl = await executeTeamTool('get_team_account_health', { owner: '陈默' }, { db, dataDir: dir, now });
    assert.equal(hl.totalManaged, 5);
    assert.equal(hl.frozenCount, 0);
    assert.equal(hl.frozenRate, 0);
    assert.equal(hl.abnormalCount, 1);
    assert.equal(hl.abnormalAccounts[0].handle, 'demo_chen_n1');
    assert.equal(hl.typeSummary.length, 3);

    const hlDrama = await executeTeamTool('get_team_account_health', { accountType: '短剧' }, { db, dataDir: dir, now });
    assert.equal(hlDrama.typeSummary.length, 1);
    assert.equal(hlDrama.typeSummary[0].accountType, '短剧');
    assert.equal(hlDrama.frozenCount, 2);

    // 双向隔离铁证：个人版 MCP 多个工具均只含个人 3 个矩阵号，绝不含队友号
    const personal = await executePersonalTool('get_matrix_overview', { range: '30d' }, { db, dataDir: dir, now });
    assert.equal(personal.accounts.length, 3);
    assert.equal(personal.accounts.some(a => a.handle === 'demo_su_d1'), false);
    const personalAnom = await executePersonalTool('get_anomalies_and_reports', { reportKind: 'week' }, { db, dataDir: dir, now });
    assert.equal(personalAnom.flaggedAccounts.some(a => a.handle === 'demo_chen_n1'), false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mcp-team.mjs stdio JSON-RPC 端到端协议握手与工具调用', async () => {
  const dir = tempDir();
  loadTeamDemo(dir, new Date('2026-12-05T10:00:00+08:00'));
  let child = null;
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'mcp-team.mjs')], {
      cwd: ROOT,
      env: { ...process.env, XM_DATA_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const responses = [];
    let buffer = '';
    const done = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mcp-team.mjs stdio 响应超时')), 5000);
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx;
        while ((idx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          responses.push(JSON.parse(line));
          if (responses.length >= 3) {
            clearTimeout(timer);
            resolve();
          }
        }
      });
      child.on('error', reject);
    });

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_team_overview', arguments: { range: 'this_week' } } })}\n`);

    await done;

    assert.equal(responses[0].result.serverInfo.name, 'x-team-monitor');
    assert.equal(responses[1].result.tools.length, 5);
    const payload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(payload.scope, 'team');
    assert.equal(payload.summary.totalAccounts, 30);
  } finally {
    try { child?.kill(); } catch { /* 已退出 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
