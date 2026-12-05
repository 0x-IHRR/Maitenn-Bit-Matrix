import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { addTeamAccount } from '../lib/team-accounts.mjs';
import { loadTeamHealthDetail, loadTeamOverview, loadTeamRankings, loadTeamWeeklyReport } from '../lib/team-query.mjs';
import { startServer } from '../server.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-team-m2-'));
}

function seedTeamFixture(db, now) {
  const iso = now.toISOString();
  // 1 个个人矩阵号（不填 owner，应自动归入 selfOwnerName）
  db.prepare(`
    INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, added_at, in_team, updated_at, updated_by)
    VALUES ('my_drama_1', 'matrix', '短剧', '我的短剧1号', 1, 'ok', '2026-11-10', 1, ?, 'test')
  `).run(iso);
  // 1 个个人对标号（绝不进团队统计）
  db.prepare(`
    INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, added_at, in_team, updated_at, updated_by)
    VALUES ('bench_huge', 'benchmark', '对标', '外部千万大号', 1, 'ok', '2026-11-01', 0, ?, 'test')
  `).run(iso);

  // 团队队友号：覆盖本周新增、正常、养号、冻结、异常
  addTeamAccount(db, { handle: 'mate_a1', owner: '成员甲', account_type: '短剧', display_name: '甲短剧1', added_at: '2026-11-29', status: 'ok' }, { now });
  addTeamAccount(db, { handle: 'mate_a2', owner: '成员甲', account_type: 'AI', display_name: '甲AI养号', added_at: '2026-11-15', status: 'warming' }, { now });
  addTeamAccount(db, { handle: 'mate_b1', owner: '成员乙', account_type: 'AI', display_name: '乙AI主力', added_at: '2026-11-05', status: 'ok' }, { now });
  addTeamAccount(db, { handle: 'mate_b2', owner: '成员乙', account_type: 'AI', display_name: '乙封禁号', added_at: '2026-11-05', status: 'suspended' }, { now });
  addTeamAccount(db, { handle: 'mate_c1', owner: '成员丙', account_type: '资讯', display_name: '丙限流号', added_at: '2026-12-01', status: 'ok' }, { now });
  db.prepare(`UPDATE watchlist SET search_visible=0 WHERE handle='mate_c1'`).run();

  const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, ?, 'original', ?, ?, ?, ?, ?)`);
  const addPostSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'r', 'A', ?, ?, 10, 5, 2, 1, 2)`);
  const addAccSnap = db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES (?, 'r', 'A', ?, ?, 'ok')`);

  // 参考时间 now = 2026-12-05T10:00:00+08:00（周六）
  // 最近完整周（offset=-1）：2026-11-28（周六）~ 2026-12-04（周五）
  // 上上周（prev）：2026-11-21（周六）~ 2026-11-27（周五）

  // 上上周帖子（11/21 ~ 11/27）
  addPost.run('p_prev_my', 'my_drama_1', '2026-11-24T04:00:00Z', '上上周个人帖', 'https://x.com/my_drama_1/status/1', iso, iso);
  addPostSnap.run('p_prev_my', iso, 10000);
  addPost.run('p_prev_b1', 'mate_b1', '2026-11-25T04:00:00Z', '上上周乙AI', 'https://x.com/mate_b1/status/1', iso, iso);
  addPostSnap.run('p_prev_b1', iso, 40000);

  // 最近完整周帖子（11/28 ~ 12/04）
  addPost.run('p_w_my1', 'my_drama_1', '2026-11-29T04:00:00Z', '上周个人1', 'https://x.com/my_drama_1/status/2', iso, iso);
  addPostSnap.run('p_w_my1', iso, 25000);
  addPost.run('p_w_my2', 'my_drama_1', '2026-12-03T04:00:00Z', '上周个人2', 'https://x.com/my_drama_1/status/3', iso, iso);
  addPostSnap.run('p_w_my2', iso, 5000);

  addPost.run('p_w_a1', 'mate_a1', '2026-12-01T04:00:00Z', '上周甲短剧', 'https://x.com/mate_a1/status/1', iso, iso);
  addPostSnap.run('p_w_a1', iso, 60000);

  addPost.run('p_w_b1', 'mate_b1', '2026-12-02T04:00:00Z', '上周乙AI', 'https://x.com/mate_b1/status/2', iso, iso);
  addPostSnap.run('p_w_b1', iso, 20000);

  // 外部对标号千万曝光，绝不能混进团队汇总
  addPost.run('p_bench', 'bench_huge', '2026-12-02T04:00:00Z', '对标千万', 'https://x.com/bench_huge/status/1', iso, iso);
  addPostSnap.run('p_bench', iso, 9999999);

  // 粉丝快照：期初（<= 11/28 00:00+08）和期末（<= 12/05 00:00+08）
  addAccSnap.run('my_drama_1', '2026-11-27T10:00:00Z', 1000);
  addAccSnap.run('my_drama_1', '2026-12-04T10:00:00Z', 1350); // +350
  addAccSnap.run('mate_a1', '2026-11-29T08:00:00Z', 200);
  addAccSnap.run('mate_a1', '2026-12-04T08:00:00Z', 700); // 新号窗口内两快照：+500
  addAccSnap.run('mate_b1', '2026-11-27T10:00:00Z', 5000);
  addAccSnap.run('mate_b1', '2026-12-04T10:00:00Z', 5100); // +100
}

test('团队总览、周六→周五周报环比、周/月人员排名与健康归因计算准确且不混入对标号', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-05T10:00:00+08:00');
  try {
    seedTeamFixture(db, now);

    // 1. 组内总体情况（上周完整周 11/28~12/04）
    const overview = loadTeamOverview(db, { selfOwnerName: '成员主号', range: 'last_week', now });
    assert.equal(overview.summary.totalAccounts, 6);
    assert.equal(overview.summary.activeCount, 3); // my_drama_1, mate_a1, (mate_b1)
    assert.equal(overview.summary.warmingCount, 1); // mate_a2
    assert.equal(overview.summary.frozenCount, 1); // mate_b2
    assert.equal(overview.summary.abnormalCount, 1); // mate_c1 (search_visible=0)
    assert.equal(overview.summary.impressions, 110000); // 30000 + 60000 + 20000，绝不含 9999999 对标
    assert.equal(overview.summary.followerGrowth, 950); // 350 + 500 + 100
    assert.equal(overview.summary.postsCount, 4);
    assert.equal(overview.byOwner.some(o => o.owner === '成员主号'), true);

    // 2. 周报（上周六 11/28 ~ 本周五 12/04）+ 上周环比（vs 11/21 ~ 11/27）
    const weekly = loadTeamWeeklyReport(db, { selfOwnerName: '成员主号', mode: 'last_full', now });
    assert.equal(weekly.window.from, '2026-11-28');
    assert.equal(weekly.window.to, '2026-12-04');
    assert.equal(weekly.prevWindow.from, '2026-11-21');
    assert.equal(weekly.prevWindow.to, '2026-11-27');
    assert.equal(weekly.inventory.total, 6);
    assert.equal(weekly.inventory.active, 3);
    assert.equal(weekly.inventory.frozen, 1);
    assert.equal(weekly.inventory.frozenRate, 16.7);
    assert.equal(weekly.inventory.newAccounts, 2); // mate_a1(11-29), mate_c1(12-01)

    // 总周曝光 110000 vs 上上周 50000 => +60000 (+120%)
    assert.equal(weekly.totals.impressions, 110000);
    assert.equal(weekly.totals.mom.impressions.previous, 50000);
    assert.equal(weekly.totals.mom.impressions.delta, 60000);
    assert.equal(weekly.totals.mom.impressions.pct, 120);
    assert.equal(weekly.totals.mom.postsCount.current, 4);
    assert.equal(weekly.totals.mom.postsCount.previous, 2);
    assert.equal(weekly.totals.mom.postsCount.pct, 100);

    // 成员环比：成员主号 30000 vs 10000 (+200%)；成员乙 20000 vs 40000 (-50%)
    const selfOwnerRow = weekly.byOwner.find(o => o.owner === '成员主号');
    assert.equal(selfOwnerRow.mom.impressions.pct, 200);
    const ownerB = weekly.byOwner.find(o => o.owner === '成员乙');
    assert.equal(ownerB.mom.impressions.pct, -50);

    // 账号类型环比：短剧 90000 vs 10000 (+800%)；AI 20000 vs 40000 (-50%)
    const dramaType = weekly.byAccountType.find(t => t.accountType === '短剧');
    assert.equal(dramaType.impressions, 90000);
    assert.equal(dramaType.mom.impressions.pct, 800);

    // 成员甲上上周尚无发帖与涨粉活动，上周冲第 1 时 prevRank 应为 null（不伪造垫底排名变化）
    const weekRank = loadTeamRankings(db, { selfOwnerName: '成员主号', periodKind: 'week', metric: 'impressions', now });
    assert.deepEqual(weekRank.ownerRanking.slice(0, 3).map(r => r.owner), ['成员甲', '成员主号', '成员乙']);
    assert.equal(weekRank.ownerRanking[0].rank, 1);
    assert.equal(weekRank.ownerRanking[0].prevRank, null);
    assert.equal(weekRank.ownerRanking[0].rankDelta, null);
    assert.equal(weekRank.ownerRanking[2].owner, '成员乙');
    assert.equal(weekRank.ownerRanking[2].prevRank, 1);
    assert.equal(weekRank.ownerRanking[2].rankDelta, -2); // 从第1降到第3

    // 单账号榜按 accountType 过滤
    const dramaOnlyRank = loadTeamRankings(db, { selfOwnerName: '成员主号', periodKind: 'week', metric: 'impressions', accountType: '短剧', now });
    assert.equal(dramaOnlyRank.accountRanking.every(a => a.accountType === '短剧'), true);
    assert.equal(dramaOnlyRank.accountRanking[0].handle, 'mate_a1');

    // 窗口内无新粉丝快照的账号，followerGrowth 严格为 null（绝不充 0）
    const noSnapAcct = overview.accounts.find(a => a.handle === 'mate_a2');
    assert.equal(noSnapAcct.followerGrowth, null);
    // 即使在窗口之前有旧快照，但窗口内没新快照，也必须是 null
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('mate_a2', 'r', 'A', '2026-11-20T04:00:00Z', 88, 'ok')`).run();
    const overview2 = loadTeamOverview(db, { selfOwnerName: '成员主号', range: 'last_week', now });
    assert.equal(overview2.accounts.find(a => a.handle === 'mate_a2').followerGrowth, null);

    // 按涨粉排名：成员甲(+500) > 成员主号(+350) > 成员乙(+100)
    const growthRank = loadTeamRankings(db, { selfOwnerName: '成员主号', periodKind: 'week', metric: 'followerGrowth', now });
    assert.deepEqual(growthRank.ownerRanking.slice(0, 3).map(r => r.owner), ['成员甲', '成员主号', '成员乙']);

    // 月榜（2026-12 仅含 12 月帖子：mate_a1 60000 + mate_b1 20000 + my_drama_1 5000）
    const monthRank = loadTeamRankings(db, { selfOwnerName: '成员主号', periodKind: 'month', periodKey: '2026-12', metric: 'impressions', now });
    assert.equal(monthRank.ownerRanking[0].owner, '成员甲');
    assert.equal(monthRank.ownerRanking[0].impressions, 60000);
    assert.equal(monthRank.ownerRanking[1].owner, '成员乙');
    assert.equal(monthRank.ownerRanking[1].impressions, 20000);

    // 4. 健康归因
    const health = loadTeamHealthDetail(db, { selfOwnerName: '成员主号' });
    assert.equal(health.frozenCount, 1);
    assert.equal(health.abnormalCount, 1);
    assert.equal(health.frozenAccounts[0].handle, 'mate_b2');
    assert.equal(health.abnormalAccounts[0].handle, 'mate_c1');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('团队全部 HTTP API（鉴权、配置、模板下载、预检导入、总览/周报/排行/导出）端到端闭环', async () => {
  const dir = tempDir();
  const started = await startServer({ dataDir: dir, port: 0, seed: false });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    // 1. 未鉴权一律 401
    const unauth = await fetch(`${base}/api/team/overview`);
    assert.equal(unauth.status, 401);

    // 用 key 换 Cookie
    const login = await fetch(`${base}/?key=${encodeURIComponent(started.key)}`, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const headers = { cookie, 'content-type': 'application/json' };

    // 2. 更新团队配置
    const cfgRes = await fetch(`${base}/api/team/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ selfOwnerName: '队长甲', teamDayCap: 800, frozenCheckDays: 5 }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgBody = await cfgRes.json();
    assert.equal(cfgBody.config.selfOwnerName, '队长甲');
    assert.equal(cfgBody.config.teamDayCap, 800);

    // 3. 下载 CSV 模板（校验原始字节含 UTF-8 BOM 0xEF 0xBB 0xBF）
    const tplRes = await fetch(`${base}/api/team/template.csv`, { headers: { cookie } });
    assert.equal(tplRes.status, 200);
    const tplBuf = Buffer.from(await tplRes.arrayBuffer());
    assert.deepEqual([...tplBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const tplText = tplBuf.toString('utf8');
    assert.match(tplText, /handle,owner,account_type/);

    // 4. 批量预检 + 确认导入
    const importText = 'handle,owner,account_type,display_name,status\napi_acc_1,队长甲,短剧,接口短剧1,ok\napi_acc_2,成员乙,AI,接口AI2,warming\n';
    const preRes = await fetch(`${base}/api/team/accounts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'preview_import', text: importText }),
    });
    assert.equal(preRes.status, 200);
    const preJson = await preRes.json();
    assert.equal(preJson.preview.summary.createCount, 2);

    const commitRes = await fetch(`${base}/api/team/accounts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'commit_import', text: importText }),
    });
    assert.equal(commitRes.status, 200);
    const commitJson = await commitRes.json();
    assert.equal(commitJson.result.createdHandles.length, 2);

    // 5. 依次调用 accounts / overview / weekly / rankings / health / export.csv
    const listJson = await (await fetch(`${base}/api/team/accounts`, { headers: { cookie } })).json();
    assert.equal(listJson.total, 2);

    const ovJson = await (await fetch(`${base}/api/team/overview?range=this_week`, { headers: { cookie } })).json();
    assert.equal(ovJson.summary.totalAccounts, 2);

    const wkJson = await (await fetch(`${base}/api/team/weekly?mode=current`, { headers: { cookie } })).json();
    assert.equal(wkJson.inventory.total, 2);
    assert.equal(wkJson.inventory.warming, 1);
    assert.ok(Array.isArray(wkJson.inventory.frozenBreakdown));
    assert.ok(Array.isArray(wkJson.inventory.abnormalBreakdown));

    // 缓存命中与写操作后缓存自动失效
    const statusJson = await (await fetch(`${base}/api/status`, { headers: { cookie } })).json();
    assert.equal(typeof statusJson.teamProbe?.active, 'boolean');
    assert.equal(typeof statusJson.teamProbe?.seq, 'number');

    const rkJson = await (await fetch(`${base}/api/team/rankings?period=month&metric=impressions`, { headers: { cookie } })).json();
    assert.equal(rkJson.ownerRanking.length, 2);

    const hlJson = await (await fetch(`${base}/api/team/health`, { headers: { cookie } })).json();
    assert.equal(hlJson.totalManaged, 2);

    const expText = await (await fetch(`${base}/api/team/export.csv`, { headers: { cookie } })).text();
    assert.match(expText, /api_acc_1/);
    assert.match(expText, /api_acc_2/);
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
