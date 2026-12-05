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

  // 验证个人版复盘最高曝光帖已补齐「评」数据，且保留首次进入提醒弹窗（仅移除顶栏铃铛）
  const appCode = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
  assert.match(appCode, /`评 \$\{metricText\(row\.top\.replies\)\}`/);
  assert.match(appCode, /id="rem-modal"/);
  assert.doesNotMatch(appCode, /id="bell-pop"/);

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
  assert.doesNotMatch(personalBar, /bell-btn/);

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
    teamConfig: { selfOwnerName: '林川', teamDayCap: 800, frozenCheckDays: 7 },
    observers: { mode: 'pool', total: 2, enabledCount: 2, readyCount: 1, items: [{ id: 'o1', label: '观察号1', authTokenMask: 'abcd…1234', state: 'auth_expired', todayCalls: 5, enabled: true }] },
    ops: { running: false },
  }, (id) => `data-fold-id="${id}"`);
  assert.match(sysHtml, /团队配置与观察号轮询池/);
  assert.match(sysHtml, /观察号1/);
  assert.match(sysHtml, /data-fold-id="team-cfg" open/);

  // 确认 css 与 js 中不再对领奖台使用与首屏 grid 冲突的 .tm-pod.r1 类名
  const cssCode = fs.readFileSync(path.join(ROOT, 'web/mt.css'), 'utf8');
  assert.doesNotMatch(cssCode, /\.tm-pod\.r1\b/);
  assert.match(cssCode, /\.tm-podium-stage/);
  assert.match(cssCode, /\.tm-pod-card\.pod-1/);
  assert.match(cssCode, /\.tm-pedestal\.ped-1/);
  assert.match(cssCode, /\.tm-charts-grid/);
});

test('loadTeamDemo 灌库（含幂等重跑）后与 server 联调：总览 dailyTrend + 4 图 + 三角领奖台 + 批量移出闭环', async () => {
  const dir = tempDir();
  const now = new Date('2026-12-05T10:00:00+08:00');
  const demo1 = loadTeamDemo(dir, now);
  const demo2 = loadTeamDemo(dir, now); // 幂等重跑不产生重复记录
  assert.equal(demo1.accounts, 30);
  assert.equal(demo2.accounts, 30);
  assert.equal(demo2.posts, demo1.posts);
  assert.ok(demo2.posts >= 100, `期望演示帖子数 >= 100，实际 ${demo2.posts}`);

  const started = await startServer({ dataDir: dir, port: 0, seed: false });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const login = await fetch(`${base}/?key=${encodeURIComponent(started.key)}`, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // 静态资源加载
    const jsRes = await fetch(`${base}/static/team.js`, { headers: { cookie } });
    assert.equal(jsRes.status, 200);
    const teamJsText = await jsRes.text();
    assert.match(teamJsText, /window\.TeamUI/);

    // 总览 / 周报 / 排行接口均有丰富演示数据（本周 30 个号；上周排除 3 个本周新增号 = 27 个）
    const ovCur = await (await fetch(`${base}/api/team/overview?range=this_week`, { headers: { cookie } })).json();
    assert.equal(ovCur.summary.totalAccounts, 30);
    assert.ok(Array.isArray(ovCur.dailyTrend) && ovCur.dailyTrend.length >= 1);

    const ov30 = await (await fetch(`${base}/api/team/overview?range=30d`, { headers: { cookie } })).json();
    assert.equal(ov30.dailyTrend.length, 30);

    const ov = await (await fetch(`${base}/api/team/overview?range=last_week`, { headers: { cookie } })).json();
    assert.equal(ov.summary.totalAccounts, 27);
    assert.equal(ov.dailyTrend.length, 7);
    assert.ok(ov.summary.impressions > 500000);
    assert.equal(ov.byOwner.length, 7);
    assert.equal(ov.byAccountType.length, 5);

    const wk = await (await fetch(`${base}/api/team/weekly?mode=last_full`, { headers: { cookie } })).json();
    assert.equal(wk.inventory.frozen, 3);

    const rk = await (await fetch(`${base}/api/team/rankings?period=week&metric=impressions`, { headers: { cookie } })).json();
    assert.equal(rk.ownerRanking.length, 7);

    // 在 VM 中用真实接口数据渲染总览页（4 图）和排行页（游戏化三角形领奖台）
    const mtCode = fs.readFileSync(path.join(ROOT, 'web/mt.js'), 'utf8');
    const ctx = {
      window: {},
      URLSearchParams,
      setTimeout,
      clearTimeout,
      addEventListener: () => {},
      document: {
        createElement: () => ({ style: {}, classList: { toggle() {} }, remove() {} }),
        addEventListener: () => {},
        body: { append: () => {} },
      },
      Editorial: { groupPill: (g) => `<span class="grp-pill">${g}</span>` },
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(mtCode, ctx);
    ctx.api = (url) => Promise.resolve(url.includes('/overview') ? ov : rk);
    ctx.postJson = () => Promise.resolve({});
    ctx.toast = () => {};
    vm.runInContext(teamJsText, ctx);

    // 预加载 overview 和 rankings 数据槽
    ctx.TeamUI.renderOverview({ ops: { running: false } }, () => {});
    ctx.TeamUI.renderRankings({ ops: { running: false } }, () => {});
    await new Promise(resolve => setTimeout(resolve, 10));

    const ovHtml = ctx.TeamUI.renderOverview({ ops: { running: false } }, () => {});
    assert.match(ovHtml, /组内日曝光与发帖走势/);
    assert.match(ovHtml, /账号类型曝光占比/);
    assert.match(ovHtml, /class="tm-donut-arc"/);
    assert.match(ovHtml, /<path d="M /); // 独立几何弧段，无全圆遮挡
    assert.match(ovHtml, /成员产出对比/);
    assert.match(ovHtml, /账号健康结构与成员分布/);

    // 点击切换成员产出图指标到净涨粉，验证瞬时重绘
    const fakeBtn = { dataset: { tmOvCm: 'followerGrowth' }, closest: (sel) => (sel === '[data-tm-ov-cm]' ? fakeBtn : null) };
    let rerendered = 0;
    await ctx.TeamUI.handleClick({ target: fakeBtn }, { render: () => { rerendered += 1; }, load: async () => {} });
    assert.equal(rerendered, 1);
    const ovGrowthHtml = ctx.TeamUI.renderOverview({ ops: { running: false } }, () => {});
    assert.match(ovGrowthHtml, /data-tm-ov-cm="followerGrowth"/);

    const rkHtml = ctx.TeamUI.renderRankings({ ops: { running: false } }, () => {});
    assert.match(rkHtml, /tm-podium-stage count-3/);
    assert.match(rkHtml, /tm-pod-card pod-1/);
    assert.match(rkHtml, /tm-pedestal ped-1/);
    assert.doesNotMatch(rkHtml, /tm-pod r1/);
    // 验证左 2 · 中 1 · 右 3 顺序（slot-2 在 slot-1 前，slot-1 在 slot-3 前）
    assert.ok(rkHtml.indexOf('slot-2') < rkHtml.indexOf('slot-1'));
    assert.ok(rkHtml.indexOf('slot-1') < rkHtml.indexOf('slot-3'));

    // 切换排行 Tab 到单账号排名与账号类型排名，领奖台随之联动
    const acctTabBtn = { dataset: { tmRkTab: 'account' }, closest: (sel) => (sel === '[data-tm-rk-tab]' ? acctTabBtn : null) };
    await ctx.TeamUI.handleClick({ target: acctTabBtn }, { render: () => {}, load: async () => {} });
    const rkAcctHtml = ctx.TeamUI.renderRankings({ ops: { running: false } }, () => {});
    assert.match(rkAcctHtml, /tm-podium-stage count-3/);
    assert.match(rkAcctHtml, /@demo_/);

    const typeTabBtn = { dataset: { tmRkTab: 'type' }, closest: (sel) => (sel === '[data-tm-rk-tab]' ? typeTabBtn : null) };
    await ctx.TeamUI.handleClick({ target: typeTabBtn }, { render: () => {}, load: async () => {} });
    const rkTypeHtml = ctx.TeamUI.renderRankings({ ops: { running: false } }, () => {});
    assert.match(rkTypeHtml, /赛道共/);

    // 批量移出（batchAction='remove'）：队友号移出，个人号只解绑不删
    const rmRes = await (await fetch(`${base}/api/team/accounts`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'batch', batchAction: 'remove', handles: ['demo_zhou_d2', 'demo_self_ai1'] }),
    })).json();
    assert.equal(rmRes.ok, true);
    assert.equal(rmRes.affected, 2);

    const afterOv = await (await fetch(`${base}/api/team/overview?range=this_week`, { headers: { cookie } })).json();
    assert.equal(afterOv.summary.totalAccounts, 28);
    // 个人矩阵号 demo_self_ai1 依然保留在个人版 /api/status 中
    const status = await (await fetch(`${base}/api/status`, { headers: { cookie } })).json();
    assert.equal(status.watchlist.some(w => w.handle === 'demo_self_ai1' && w.enabled), true);
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('边界保护：真实库拒绝误跑 loadTeamDemo、周六早间本周有帖且涨粉不倒挂、图表空态/未获取/最大余数法/1~2人领奖台', async () => {
  const { openDatabase } = await import('../lib/db.mjs');
  const { loadTeamOverview } = await import('../lib/team-query.mjs');
  const { readTeamConfig, writeTeamConfig } = await import('../lib/team-config.mjs');

  // 1. 真实库防误删保护（含类似 demo 前缀的真实号 demon_real 绝不被误删，team.json 绝不被覆盖）
  const realDir = tempDir();
  try {
    writeTeamConfig(realDir, { selfOwnerName: '正式本人', teamDayCap: 500, frozenCheckDays: 7 });
    const db = openDatabase(path.join(realDir, 'monitor.db'));
    const nowIso = '2026-12-05T08:00:00+08:00';
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, owner, in_team, updated_at, updated_by) VALUES ('demon_real', 'team', 'AI', '真实号', 1, 'ok', '正式本人', 1, ?, 'test')`).run(nowIso);
    db.close();

    assert.throws(() => loadTeamDemo(realDir, new Date(nowIso)), /拒绝写入演示数据/);
    assert.equal(readTeamConfig(realDir).selfOwnerName, '正式本人');
    const checkDb = openDatabase(path.join(realDir, 'monitor.db'));
    assert.equal(checkDb.prepare(`SELECT COUNT(*) AS n FROM watchlist WHERE handle='demon_real'`).get().n, 1);
    checkDb.close();
  } finally {
    fs.rmSync(realDir, { recursive: true, force: true });
  }

  // 2. 周六早间 08:00 边界：本周有帖且本周新增号涨粉为正（不倒挂）
  const satDir = tempDir();
  try {
    const satMorning = new Date('2026-12-05T08:00:00+08:00');
    loadTeamDemo(satDir, satMorning);
    const db = openDatabase(path.join(satDir, 'monitor.db'));
    const ovSat = loadTeamOverview(db, { selfOwnerName: '林川', range: 'this_week', now: satMorning });
    assert.ok(ovSat.summary.postsCount > 0, '周六早间本周应有帖子');
    assert.ok(ovSat.summary.impressions > 0, '周六早间本周应有曝光');
    const newAcct = ovSat.accounts.find(a => a.handle === 'demo_su_s2');
    assert.equal(newAcct.followerGrowth, 110);
    db.close();
  } finally {
    fs.rmSync(satDir, { recursive: true, force: true });
  }

  // 3. 有帖但曝光未获取（null）+ 无帖账号混在一起时，整组 impressions 保持 null 不被 0 吞掉
  const nullDir = tempDir();
  try {
    const db = openDatabase(path.join(nullDir, 'monitor.db'));
    const now = new Date('2026-12-05T12:00:00+08:00');
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, owner, in_team, updated_at, updated_by) VALUES ('a_posted', 'team', 'AI', '发帖未取曝光', 1, 'ok', '甲', 1, ?, 't')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, owner, in_team, updated_at, updated_by) VALUES ('b_nopost', 'team', 'AI', '未发帖', 1, 'ok', '甲', 1, ?, 't')`).run(now.toISOString());
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('p_null_1', 'a_posted', 'original', '2026-12-05T02:00:00Z', 'hello', 'https://x.com/a/1', ?, ?)`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES ('p_null_1', 'r1', 'A', ?, NULL, 10)`).run(now.toISOString());
    const ovNull = loadTeamOverview(db, { selfOwnerName: '甲', range: 'this_week', now });
    assert.equal(ovNull.summary.postsCount, 1);
    assert.equal(ovNull.summary.impressions, null);
    assert.equal(ovNull.summary.avgImpressions, null);
    db.close();
  } finally {
    fs.rmSync(nullDir, { recursive: true, force: true });
  }

  // 4. 前端边界渲染：空数据、全未获取曝光、健康最大余数法总和=100.0%、0/1/2 人领奖台与负涨粉
  const mtCode = fs.readFileSync(path.join(ROOT, 'web/mt.js'), 'utf8');
  const teamCode = fs.readFileSync(path.join(ROOT, 'web/team.js'), 'utf8');
  async function renderInVm(mockOv, mockRk) {
    const ctx = {
      window: {},
      URLSearchParams,
      setTimeout,
      clearTimeout,
      addEventListener: () => {},
      document: {
        createElement: () => ({ style: {}, classList: { toggle() {} }, remove() {} }),
        addEventListener: () => {},
        body: { append: () => {} },
      },
      Editorial: { groupPill: (g) => `<span>${g}</span>` },
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(mtCode, ctx);
    ctx.api = (url) => Promise.resolve(url.includes('/overview') ? mockOv : mockRk);
    ctx.postJson = () => Promise.resolve({});
    ctx.toast = () => {};
    vm.runInContext(teamCode, ctx);
    ctx.TeamUI.renderOverview({ ops: { running: false } }, () => {});
    ctx.TeamUI.renderRankings({ ops: { running: false } }, () => {});
    await new Promise(resolve => setTimeout(resolve, 5));
    return {
      ovHtml: ctx.TeamUI.renderOverview({ ops: { running: false } }, () => {}),
      rkHtml: ctx.TeamUI.renderRankings({ ops: { running: false } }, () => {}),
      ctx,
    };
  }

  // 4a. 空数据 + 0 人领奖台
  const emptyRes = await renderInVm(
    { range: 'this_week', window: { fullLabel: '空' }, summary: { totalAccounts: 0, activeCount: 0, warmingCount: 0, frozenCount: 0, abnormalCount: 0, postsCount: 0, impressions: 0 }, dailyTrend: [{ date: '2026-12-05', label: '12/5', postsCount: 0, impressions: 0, activeAccounts: 0 }], byOwner: [], byAccountType: [], accounts: [] },
    { periodKind: 'week', metric: 'impressions', window: { key: '2026-12-05', fullLabel: '' }, periodOptions: [], ownerRanking: [], accountRanking: [], typeRanking: [], availableTypes: [] },
  );
  assert.match(emptyRes.ovHtml, /当前窗口暂无发帖与曝光记录/);
  assert.doesNotMatch(emptyRes.rkHtml, /tm-podium-stage/);

  // 4b. 全未获取曝光 + 最大余数法（总6号: 1正常/1养号/1异常/3冻结 -> 不超100%）+ 1人领奖台
  const missingRes = await renderInVm(
    {
      range: 'this_week',
      window: { fullLabel: '未获取' },
      summary: { totalAccounts: 6, activeCount: 1, warmingCount: 1, frozenCount: 3, abnormalCount: 1, activeRate: 16.7, frozenRate: 50, postsCount: 2, impressions: null, followerGrowth: -30 },
      dailyTrend: [{ date: '2026-12-05', label: '12/5', postsCount: 2, impressions: null, activeAccounts: 1 }],
      byOwner: [{ owner: '独行', totalAccounts: 6, activeCount: 1, warmingCount: 1, frozenCount: 3, abnormalCount: 1, frozenRate: 50, postsCount: 2, impressions: null, avgImpressions: null, followerGrowth: -30 }],
      byAccountType: [{ accountType: 'AI', totalAccounts: 6, activeCount: 1, frozenCount: 3, postsCount: 2, impressions: null, avgImpressions: null, followerGrowth: -30 }],
      accounts: [],
    },
    {
      periodKind: 'week',
      metric: 'followerGrowth',
      window: { key: '2026-12-05', fullLabel: '' },
      periodOptions: [],
      ownerRanking: [{ rank: 1, prevRank: null, rankDelta: null, owner: '独行', totalAccounts: 6, activeCount: 1, frozenCount: 3, postsCount: 2, metricValue: -30, followerGrowth: -30 }],
      accountRanking: [],
      typeRanking: [],
      availableTypes: ['AI'],
    },
  );
  assert.match(missingRes.ovHtml, /曝光未获取 · 仅展示发帖曲线/);
  assert.match(missingRes.ovHtml, /当前窗口曝光尚未获取，暂不绘制占比圆环/);
  // 提取健康图例 4 个百分比，验证精确加总为 100.0%
  const hlMatches = [...missingRes.ovHtml.matchAll(/class="tm-hl-item">[\s\S]*?<small>([0-9.]+)%<\/small>/g)].map(m => Number(m[1]));
  assert.equal(hlMatches.length, 4);
  assert.equal(Math.round(hlMatches.reduce((a, b) => a + b, 0) * 10), 1000);
  assert.match(missingRes.rkHtml, /tm-podium-stage count-1/);

  // 4c. 2 人领奖台（左 2 · 右 1）
  const twoRes = await renderInVm(
    { range: 'this_week', window: { fullLabel: '' }, summary: { totalAccounts: 2, activeCount: 2, warmingCount: 0, frozenCount: 0, abnormalCount: 0, postsCount: 0, impressions: 0 }, dailyTrend: [], byOwner: [], byAccountType: [], accounts: [] },
    {
      periodKind: 'week',
      metric: 'impressions',
      window: { key: '2026-12-05', fullLabel: '' },
      periodOptions: [],
      ownerRanking: [
        { rank: 1, prevRank: 2, rankDelta: 1, owner: '甲', totalAccounts: 1, activeCount: 1, frozenCount: 0, postsCount: 1, metricValue: 5000, followerGrowth: 10 },
        { rank: 2, prevRank: 1, rankDelta: -1, owner: '乙', totalAccounts: 1, activeCount: 1, frozenCount: 0, postsCount: 1, metricValue: 3000, followerGrowth: 5 },
      ],
      accountRanking: [],
      typeRanking: [],
      availableTypes: [],
    },
  );
  assert.match(twoRes.rkHtml, /tm-podium-stage count-2/);
  assert.ok(twoRes.rkHtml.indexOf('slot-2') < twoRes.rkHtml.indexOf('slot-1'));
});

test('右侧可滚动双层详情抽屉（成员详情 -> 单账号公开帖子流水）：API 隔离与前端双层交互闭环', async () => {
  const dir = tempDir();
  const now = new Date('2026-12-05T12:30:00+08:00');
  loadTeamDemo(dir, now);

  // 额外插入 1 个个人对标号，验证 /api/team/member 与 /api/team/account-posts 严格不泄露对标
  const { openDatabase } = await import('../lib/db.mjs');
  const db = openDatabase(path.join(dir, 'monitor.db'));
  db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, in_team, updated_at, updated_by) VALUES ('bench_secret', 'benchmark', '对标', '外部对标', 1, 'ok', 0, ?, 'test')`).run(now.toISOString());
  db.close();

  const started = await startServer({ dataDir: dir, port: 0, seed: false });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const login = await fetch(`${base}/?key=${encodeURIComponent(started.key)}`, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // 1. /api/team/member 参数校验与 404
    const badMem = await fetch(`${base}/api/team/member`, { headers: { cookie } });
    assert.equal(badMem.status, 400);
    const missMem = await fetch(`${base}/api/team/member?owner=${encodeURIComponent('查无此人')}`, { headers: { cookie } });
    assert.equal(missMem.status, 404);

    // 2. /api/team/member 正常返回：排名、曝光占比、个人日走势、赛道拆解、Top 5 帖、名下账号明细
    const memRes = await fetch(`${base}/api/team/member?owner=${encodeURIComponent('苏晴')}&range=last_week`, { headers: { cookie } });
    assert.equal(memRes.status, 200);
    const mem = await memRes.json();
    assert.equal(mem.owner, '苏晴');
    assert.equal(mem.dailyTrend.length, 7);
    assert.ok(mem.rank >= 1 && mem.rank <= 7);
    assert.ok(mem.impressionsSharePct > 0 && mem.impressionsSharePct <= 100);
    assert.equal(mem.availableOwners.length, 7);
    assert.ok(mem.topPosts.length >= 1 && mem.topPosts.length <= 5);
    assert.equal(mem.accounts.every(a => a.owner === '苏晴'), true);

    // 3. /api/team/account-posts：对标号拒绝返回 404；团队成员账号正常返回公开帖子与赞转评藏
    const benchRes = await fetch(`${base}/api/team/account-posts?handle=bench_secret`, { headers: { cookie } });
    assert.equal(benchRes.status, 404);

    const acctRes = await fetch(`${base}/api/team/account-posts?handle=demo_su_d1&range=30d`, { headers: { cookie } });
    assert.equal(acctRes.status, 200);
    const acctData = await acctRes.json();
    assert.equal(acctData.account.handle, 'demo_su_d1');
    assert.equal(acctData.account.owner, '苏晴');
    assert.ok(acctData.posts.length >= 5);
    assert.ok(acctData.posts[0].createdAt >= acctData.posts[acctData.posts.length - 1].createdAt);
    assert.equal(typeof acctData.posts[0].likes, 'number');
    assert.equal(typeof acctData.posts[0].replies, 'number');
    assert.equal(typeof acctData.posts[0].bookmarks, 'number');

    // 4. 在 VM 中验证持久抽屉外壳双层打开、切换与 Escape 关闭
    const mtCode = fs.readFileSync(path.join(ROOT, 'web/mt.js'), 'utf8');
    const teamCode = fs.readFileSync(path.join(ROOT, 'web/team.js'), 'utf8');
    let drawerRoot = null;
    const hdNode = { innerHTML: '' };
    const bodyNode = { innerHTML: '', scrollTop: 0 };
    const asideNode = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    const drawerHtml = () => `${hdNode.innerHTML}\n${bodyNode.innerHTML}`;
    const keyListeners = [];
    const bodyEl = {
      style: { overflow: '' },
      append(el) { if (el.id === 'tm-drawer-root') drawerRoot = el; },
    };
    const ctx = {
      window: {},
      URLSearchParams,
      setTimeout,
      clearTimeout,
      addEventListener: (ev, fn) => { if (ev === 'keydown') keyListeners.push(fn); },
      document: {
        getElementById: (id) => (id === 'tm-drawer-root' ? drawerRoot : null),
        createElement: () => ({
          id: '',
          className: '',
          innerHTML: '',
          style: {},
          classList: {
            set: new Set(),
            toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); },
          },
          querySelector: (sel) => {
            if (sel === '.tm-drawer-hd') return hdNode;
            if (sel === '.tm-drawer-body') return bodyNode;
            if (sel === '.tm-drawer') return asideNode;
            return null;
          },
          remove() {},
        }),
        addEventListener: () => {},
        body: bodyEl,
      },
      Editorial: { groupPill: (g) => `<span class="grp-pill">${g}</span>` },
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(mtCode, ctx);
    ctx.api = (url) => {
      if (url.includes('/api/team/member')) return Promise.resolve(mem);
      if (url.includes('/api/team/account-posts')) return Promise.resolve(acctData);
      return Promise.resolve({});
    };
    ctx.postJson = () => Promise.resolve({});
    ctx.toast = () => {};
    vm.runInContext(teamCode, ctx);

    // 打开成员详情抽屉（第一层）
    ctx.TeamUI.openMemberDrawer('苏晴', { range: 'last_week' });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(ctx.TeamUI.isDrawerOpen(), true);
    assert.equal(bodyEl.style.overflow, 'hidden');
    assert.match(drawerHtml(), /苏晴 · 日曝光与发帖走势/);
    assert.match(drawerHtml(), /窗口最高曝光 Top 5 帖/);
    assert.match(drawerHtml(), /追光短剧1号/);

    // 点击成员名下账号钻入第二层（单账号公开帖子流水）
    const openAcctEl = {
      dataset: { tmOpenAccount: 'demo_su_d1', tmAcctOwner: '苏晴', tmCtxRange: '30d' },
      closest: (sel) => (sel === '[data-tm-open-account]' ? openAcctEl : null),
    };
    await ctx.TeamUI.handleClick({ target: openAcctEl }, { render: () => {}, load: async () => {} });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(drawerHtml(), /← 返回 苏晴/);
    assert.match(drawerHtml(), /公开帖子流水/);
    assert.match(drawerHtml(), /去 X 看原帖/);

    // 点击按曝光最高排序（服务端 sort=impressions 请求）
    const sortEl = { dataset: { tmDrPsort: 'impressions' }, closest: (sel) => (sel === '[data-tm-dr-psort]' ? sortEl : null) };
    await ctx.TeamUI.handleClick({ target: sortEl }, { render: () => {}, load: async () => {} });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(drawerHtml(), /data-tm-dr-psort="impressions"/);

    // 点返回回到成员详情层
    const backEl = { dataset: { tmDrBack: '苏晴' }, closest: (sel) => (sel === '[data-tm-dr-back]' ? backEl : null) };
    await ctx.TeamUI.handleClick({ target: backEl }, { render: () => {}, load: async () => {} });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(drawerHtml(), /窗口最高曝光 Top 5 帖/);

    // 按 Escape 关闭抽屉并解锁页面滚动
    keyListeners.forEach(fn => fn({ key: 'Escape' }));
    assert.equal(ctx.TeamUI.isDrawerOpen(), false);
    assert.equal(bodyEl.style.overflow, '');

    // 5. 安全与边界回归：恶意 URL 过滤、LIMIT 截断不误算互动、新入组号查历史周同口径、暂搁可回看/移出与解绑 404
    const db2 = openDatabase(path.join(dir, 'monitor.db'));
    db2.prepare(`UPDATE posts SET url = 'javascript:alert(1)' WHERE handle = 'demo_su_d1'`).run();
    db2.prepare(`UPDATE watchlist SET status = 'paused', enabled = 0 WHERE handle = 'demo_shen_t1'`).run();
    db2.prepare(`UPDATE watchlist SET status = 'removed', enabled = 0 WHERE handle = 'demo_zhou_d2'`).run();
    db2.prepare(`UPDATE watchlist SET in_team = 0 WHERE handle = 'demo_self_tech1'`).run();
    db2.close();

    // 5a. 截断 LIMIT=2 时，顶部全窗口互动汇总与无截断时一致，且后端 sort=impressions 直接返回全局最高曝光帖，恶意 URL 被清洗
    const fullAcct = await (await fetch(`${base}/api/team/account-posts?handle=demo_su_d1&range=30d&limit=200`, { headers: { cookie } })).json();
    const truncAcct = await (await fetch(`${base}/api/team/account-posts?handle=demo_su_d1&range=30d&limit=2&sort=impressions`, { headers: { cookie } })).json();
    assert.equal(truncAcct.posts.length, 2);
    assert.equal(truncAcct.truncated, fullAcct.totalPosts > 2);
    assert.equal(truncAcct.account.likes, fullAcct.account.likes);
    assert.equal(truncAcct.account.bookmarks, fullAcct.account.bookmarks);
    assert.ok(truncAcct.posts[0].impressions >= truncAcct.posts[1].impressions);
    assert.match(truncAcct.posts[0].url, /^https:\/\/x\.com\//);
    assert.doesNotMatch(truncAcct.posts[0].url, /javascript:/i);

    // 5b. 本周新增号 demo_su_s2 查上周历史窗口：上下同口径（0帖、空数组、有 windowNote）
    const histNew = await (await fetch(`${base}/api/team/account-posts?handle=demo_su_s2&range=last_week`, { headers: { cookie } })).json();
    assert.equal(histNew.totalPosts, 0);
    assert.equal(histNew.posts.length, 0);
    assert.equal(histNew.account.likes, null);
    assert.match(histNew.windowNote, /入组/);

    // 5c. 暂搁号可只读回看历史公开帖；已移出号与已解绑个人矩阵号严格 404
    const pausedRes = await fetch(`${base}/api/team/account-posts?handle=demo_shen_t1&range=30d`, { headers: { cookie } });
    assert.equal(pausedRes.status, 200);
    const pausedData = await pausedRes.json();
    assert.match(pausedData.windowNote, /暂搁/);
    const removedRes = await fetch(`${base}/api/team/account-posts?handle=demo_zhou_d2&range=30d`, { headers: { cookie } });
    assert.equal(removedRes.status, 404);
    const unboundRes = await fetch(`${base}/api/team/account-posts?handle=demo_self_tech1&range=30d`, { headers: { cookie } });
    assert.equal(unboundRes.status, 404);

    // 5d. A -> B 异步乱序回包与 invalidate() 探活轮询期间，抽屉不串数据、不卡死
    const pending = [];
    ctx.api = (url) => new Promise((resolve) => { pending.push({ url, resolve }); });
    ctx.TeamUI.openMemberDrawer('苏晴', { range: 'this_week' });
    ctx.TeamUI.openMemberDrawer('陈默', { range: 'this_week' });
    ctx.TeamUI.invalidate(); // 模拟探活轮询刷新，不应作废陈默的在途请求
    assert.equal(pending.length, 2);
    // 故意先回过期的「苏晴」旧包，再回最新的「陈默」包
    pending[0].resolve({ ...mem, owner: '苏晴' });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.doesNotMatch(drawerHtml(), /苏晴 · 日曝光与发帖走势/);
    pending[1].resolve({ ...mem, owner: '陈默' });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.match(drawerHtml(), /陈默 · 日曝光与发帖走势/);
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
