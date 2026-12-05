import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { loadTeamDemo } from '../lib/team-demo.mjs';
import { startServer } from '../server.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-team-m3-'));
}

test('前端脚本（mt.js / team.js / app.js）语法完整解析，个人复盘最高曝光帖含评论指标，顶栏支持个人/团队切换', () => {
  for (const rel of ['web/mt.js', 'web/metrics.js', 'web/editorial.js', 'web/team.js', 'web/app.js']) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotThrow(() => new Function(code), `${rel} 存在语法错误`);
  }

  // 验证个人版复盘最高曝光帖已补齐「评」数据
  const appCode = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
  assert.match(appCode, /`评 \$\{metricText\(row\.top\.replies\)\}`/);

  // 在隔离 VM 中运行 mt.js + team.js，验证顶栏双模式切换与系统观察号池渲染
  const mtCode = fs.readFileSync(path.join(ROOT, 'web/mt.js'), 'utf8');
  const teamCode = fs.readFileSync(path.join(ROOT, 'web/team.js'), 'utf8');
  const ctx = {
    window: {},
    addEventListener: () => {},
    document: {
      createElement: () => ({ style: {}, classList: { toggle() {} } }),
      addEventListener: () => {},
      body: { append: () => {} },
    },
    api: () => Promise.resolve({}),
    postJson: () => Promise.resolve({}),
    Editorial: { groupPill: (g) => `<span>${g}</span>` },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(mtCode, ctx);
  vm.runInContext(teamCode, ctx);

  const personalBar = ctx.topbar({ runs: [], matrix: [] }, 'screen', 'personal');
  assert.match(personalBar, /data-ws-mode="personal"/);
  assert.match(personalBar, /data-ws-mode="team"/);
  assert.match(personalBar, /#\/matrix/);

  const teamBar = ctx.topbar({
    runs: [],
    matrix: [],
    observers: { mode: 'pool', total: 2, readyCount: 1, items: [{ id: 'o1', state: 'auth_expired' }] },
  }, 'team-overview', 'team');
  assert.match(teamBar, /#\/team\/overview/);
  assert.match(teamBar, /#\/team\/weekly/);
  assert.match(teamBar, /#\/team\/rankings/);
  assert.match(teamBar, /#\/team\/accounts/);
  assert.doesNotMatch(teamBar, /href="#\/matrix"/);
  assert.match(teamBar, /观察号过期 1/);

  const sysHtml = ctx.TeamUI.renderSystemSection({
    teamConfig: { selfOwnerName: '成员甲', teamDayCap: 600, frozenCheckDays: 7 },
    observers: { mode: 'pool', total: 2, enabledCount: 2, readyCount: 1, items: [{ id: 'o1', label: '观察号1', authTokenMask: 'abcd…1234', state: 'auth_expired', todayCalls: 5, enabled: true }] },
    ops: { running: false },
  }, (id) => `data-fold-id="${id}"`);
  assert.match(sysHtml, /团队配置与观察号轮询池/);
  assert.match(sysHtml, /观察号1/);
  assert.match(sysHtml, /data-fold-id="team-cfg" open/);
});

test('loadTeamDemo 灌库后与 server 联调：静态资源 /static/team.js 与团队批量移出（batchAction=remove）闭环', async () => {
  const dir = tempDir();
  const demo = loadTeamDemo(dir, new Date('2026-12-05T10:00:00+08:00'));
  assert.equal(demo.accounts, 11);

  const started = await startServer({ dataDir: dir, port: 0, seed: false });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const login = await fetch(`${base}/?key=${encodeURIComponent(started.key)}`, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // 静态资源加载
    const jsRes = await fetch(`${base}/static/team.js`, { headers: { cookie } });
    assert.equal(jsRes.status, 200);
    assert.match(await jsRes.text(), /window\.TeamUI/);

    // 总览 / 周报 / 排行接口均有演示数据（本周 11 个号；上周排除 2 个本周新增号 = 9 个）
    const ovCur = await (await fetch(`${base}/api/team/overview?range=this_week`, { headers: { cookie } })).json();
    assert.equal(ovCur.summary.totalAccounts, 11);
    const ov = await (await fetch(`${base}/api/team/overview?range=last_week`, { headers: { cookie } })).json();
    assert.equal(ov.summary.totalAccounts, 9);
    assert.ok(ov.summary.impressions > 300000);

    const wk = await (await fetch(`${base}/api/team/weekly?mode=last_full`, { headers: { cookie } })).json();
    assert.equal(wk.inventory.frozen, 2);

    // 批量移出（batchAction='remove'）：队友号移出，个人号只解绑不删
    const rmRes = await (await fetch(`${base}/api/team/accounts`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'batch', batchAction: 'remove', handles: ['demo_zhou_d2', 'demo_self_ai'] }),
    })).json();
    assert.equal(rmRes.ok, true);
    assert.equal(rmRes.affected, 2);

    const afterOv = await (await fetch(`${base}/api/team/overview?range=this_week`, { headers: { cookie } })).json();
    assert.equal(afterOv.summary.totalAccounts, 9);
    // 个人矩阵号 demo_self_ai 依然保留在个人版 /api/status 中
    const status = await (await fetch(`${base}/api/status`, { headers: { cookie } })).json();
    assert.equal(status.watchlist.some(w => w.handle === 'demo_self_ai' && w.enabled), true);
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
