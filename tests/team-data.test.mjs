import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyAccess } from '../lib/auth.mjs';
import { migrate, openDatabase } from '../lib/db.mjs';
import { dramaSnapshotRows } from '../lib/drama-sheet.mjs';
import { loadAccountCurves, loadMatrixBundle, loadPausedAccounts, loadPosts } from '../lib/matrix-query.mjs';
import { executeTool } from '../lib/mcp-tools.mjs';
import { readSyncSchedule, writeSyncSchedule } from '../lib/plan.mjs';
import { syncPlist } from '../lib/plist.mjs';
import { buildReport } from '../lib/reports.mjs';
import {
  addTeamAccount,
  batchUpdateTeamAccounts,
  classifyAccountHealth,
  cleanHandleInput,
  commitTeamImport,
  exportTeamAccountsCsv,
  listTeamAccounts,
  previewTeamImport,
  teamTemplateCsv,
  updateTeamAccount,
} from '../lib/team-accounts.mjs';
import { DEFAULT_TEAM_CONFIG, readTeamConfig, teamConfigPath, writeTeamConfig } from '../lib/team-config.mjs';
import { addAccount, exportCsv, listWatch, syncWatchlist } from '../lib/watchlist.mjs';
import {
  monthBounds,
  monthBoundsByYm,
  previousMonthWindow,
  previousWeekWindow,
  recentWeekOptions,
  saturdayOfWeek,
  weekBounds,
  weekBoundsByStart,
} from '../lib/week-window.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-team-m1-'));
}

test('周六→周五周期与月度窗口计算覆盖跨周、跨月、跨年与非法日期防崩', () => {
  assert.equal(saturdayOfWeek('2026-12-05'), '2026-12-05');
  assert.equal(saturdayOfWeek('2026-12-06'), '2026-12-05');
  assert.equal(saturdayOfWeek('2026-12-07'), '2026-12-05');
  assert.equal(saturdayOfWeek('2026-12-04'), '2026-11-28');

  const fri = new Date('2026-12-04T15:00:00+08:00');
  const curFri = weekBounds(fri, { offset: 0 });
  assert.equal(curFri.from, '2026-11-28');
  assert.equal(curFri.to, '2026-12-04');
  assert.equal(curFri.until, '2026-12-05');
  assert.equal(curFri.inProgress, true);

  const lastFull = weekBounds(fri, { offset: -1 });
  assert.equal(lastFull.from, '2026-11-21');
  assert.equal(lastFull.to, '2026-11-27');
  assert.equal(lastFull.until, '2026-11-28');
  assert.equal(lastFull.inProgress, false);

  const prev = previousWeekWindow(lastFull, fri);
  assert.equal(prev.from, '2026-11-14');
  assert.equal(prev.to, '2026-11-20');

  const byMid = weekBoundsByStart('2026-12-02', fri);
  assert.equal(byMid.from, '2026-11-28');
  assert.equal(byMid.to, '2026-12-04');

  // 非法日期不抛 RangeError，回退默认窗口
  assert.equal(weekBoundsByStart('2026-99-99', fri).from, '2026-11-21');
  assert.equal(monthBoundsByYm('2026-13', fri).key, '2026-12');

  const jan = new Date('2026-01-15T10:00:00+08:00');
  const m0 = monthBounds(jan, { offset: 0 });
  assert.equal(m0.from, '2026-01-01');
  assert.equal(m0.to, '2026-01-31');
  const mPrev = previousMonthWindow(m0, jan);
  assert.equal(mPrev.from, '2025-12-01');
  assert.equal(mPrev.to, '2025-12-31');
  assert.equal(recentWeekOptions(fri, 4).length, 4);
});

test('team.json 默认本人名为「我」（隐私安全）且权限 600，支持自定义覆盖与 auth 预留', () => {
  const dir = tempDir();
  try {
    const def = readTeamConfig(dir);
    assert.equal(def.selfOwnerName, '我');
    assert.equal(def.teamDayCap, DEFAULT_TEAM_CONFIG.teamDayCap);

    const saved = writeTeamConfig(dir, { selfOwnerName: '成员甲', teamDayCap: 900, frozenCheckDays: 5 });
    assert.equal(saved.selfOwnerName, '成员甲');
    assert.equal(saved.teamDayCap, 900);
    assert.equal(saved.frozenCheckDays, 5);
    assert.equal(fs.statSync(teamConfigPath(dir)).mode & 0o777, 0o600);
    assert.equal(readTeamConfig(dir).selfOwnerName, '成员甲');

    assert.deepEqual(verifyAccess('secret-key-1234567890', 'secret-key-1234567890'), { ok: true, role: 'admin', owner: null });
    assert.deepEqual(verifyAccess('wrong', 'secret-key-1234567890'), { ok: false, role: null, owner: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('watchlist 补列幂等迁移、上海时区 added_at 回填，且个人 CSV 同步绝不污染/覆写解绑态', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    // UTC 2026-10-12T18:00:00Z = 上海时间 2026-10-13 02:00，验证按上海日期回填
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('old_my', 'matrix', '短剧', '老个人号', 1, 'ok', '2026-10-12T18:00:00Z', 'seed')`).run();
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('old_bench', 'benchmark', '对标', '老对标号', 1, 'ok', '2026-10-15T08:00:00Z', 'seed')`).run();
    migrate(db);
    migrate(db);

    const oldMy = db.prepare('SELECT * FROM watchlist WHERE handle=?').get('old_my');
    const oldBench = db.prepare('SELECT * FROM watchlist WHERE handle=?').get('old_bench');
    assert.equal(oldMy.added_at, '2026-10-13');
    assert.equal(oldMy.in_team, 1);
    assert.equal(oldMy.tags, '');
    assert.equal(oldBench.in_team, 0);

    // 主动将 old_my 解绑团队，后续个人 CSV 同步必须保留 in_team=0
    updateTeamAccount(db, 'old_my', { in_team: false });
    assert.equal(db.prepare('SELECT in_team FROM watchlist WHERE handle=?').get('old_my').in_team, 0);

    // 写入团队账号后，执行个人 CSV 导出与双向导入
    addTeamAccount(db, { handle: 'teammate_01', owner: '成员乙', account_type: 'AI', display_name: 'AI主号' });
    const csvFile = exportCsv(db, dir);
    const csvText = fs.readFileSync(csvFile, 'utf8');
    assert.equal(csvText.includes('teammate_01'), false);
    assert.equal(listWatch(db).some(r => r.handle === 'teammate_01'), false);

    fs.writeFileSync(csvFile, `${csvText}new_personal,matrix,短剧,新个人号,1,备注\r\n`);
    const synced = syncWatchlist(db, dir);
    assert.equal(synced.action, 'import');
    assert.equal(db.prepare('SELECT in_team FROM watchlist WHERE handle=?').get('old_my').in_team, 0);
    const mate = db.prepare('SELECT * FROM watchlist WHERE handle=?').get('teammate_01');
    assert.equal(mate.list, 'team');
    assert.equal(mate.enabled, 1);
    assert.equal(mate.owner, '成员乙');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('健康分层口径准确区分正常、养号（且不吞限流信号）、冻结、异常细分与暂搁', () => {
  assert.equal(classifyAccountHealth({ status: 'ok', enabled: 1 }).bucket, 'active');
  assert.equal(classifyAccountHealth({ status: 'pending', enabled: 1 }).bucket, 'active');
  const warmOk = classifyAccountHealth({ status: 'warming', enabled: 1 });
  assert.equal(warmOk.bucket, 'warming');
  assert.equal(warmOk.isAbnormal, false);
  const warmHidden = classifyAccountHealth({ status: 'warming', enabled: 1, search_visible: 0 });
  assert.equal(warmHidden.bucket, 'warming');
  assert.equal(warmHidden.isAbnormal, true);
  assert.equal(warmHidden.reasons.some(r => r.includes('限流')), true);

  assert.equal(classifyAccountHealth({ status: 'suspended', enabled: 0 }).bucket, 'frozen');
  assert.equal(classifyAccountHealth({ status: 'dead', enabled: 1 }).bucket, 'frozen');
  assert.equal(classifyAccountHealth({ status: 'not_found', enabled: 1 }).bucket, 'frozen');
  const hidden = classifyAccountHealth({ status: 'ok', enabled: 1, search_visible: 0 });
  assert.equal(hidden.bucket, 'abnormal');
  assert.equal(hidden.isFrozen, false);
  assert.equal(classifyAccountHealth({ status: 'protected', enabled: 1 }).bucket, 'abnormal');
  assert.equal(classifyAccountHealth({ status: 'paused', enabled: 0 }).bucket, 'inactive');
  assert.equal(classifyAccountHealth({ status: 'removed', enabled: 0 }).bucket, 'inactive');
});

test('标准模板、含空行精确行号、2步导入、个人号不覆写、team恒in_team=1、已移出可查与600+号无截断无损复导', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-05T10:00:00+08:00');
  try {
    const tpl = teamTemplateCsv();
    assert.equal(tpl.startsWith('\uFEFF'), true);
    assert.equal(cleanHandleInput('https://x.com/Alpha_01/status/12345'), 'Alpha_01');
    assert.equal(cleanHandleInput('@beta_02'), 'beta_02');

    // 含空行和注释行的 CSV，报错行号必须精确指向文件第 6 行
    const spacedCsv = [
      'handle,owner,account_type',
      '# 注释行',
      '',
      'valid_one,成员甲,短剧',
      '',
      'bad handle!!,,',
    ].join('\n');
    const spacedPre = previewTeamImport(db, spacedCsv, { now });
    const badRow = spacedPre.items.find(i => i.action === 'error');
    assert.equal(badRow.lineNo, 6);

    // 预置个人矩阵号与个人对标号
    addAccount(db, dir, { handle: 'my_drama', list: 'matrix', group: '短剧', display_name: '我的短剧', note: '个人原备注' });
    addAccount(db, dir, { handle: 'ref_bench', list: 'benchmark', group: '对标', display_name: '外部对标' });

    const tsv = [
      '用户名\t归属成员\t账号类型\t账号名称\t入组日期\t标签\t状态\t备注',
      'https://x.com/alice_ai\t成员甲\tAI\tAI主号\t2026-12-01\t英文|重点号\tok\t主力',
      '@bob_drama\t成员乙\t短剧\t短剧1号\t2026/12/2\t新号\t养号\t刚起号',
      'dead_acc\t成员乙\t短剧\t封掉的号\t2026-11-20\t\t冻结\t已封',
      'priv_acc\t成员乙\t资讯\t私密号\t2026-11-22\t\tprotected\t仅粉丝',
      'my_drama\t成员甲\t其他赛道\t企图覆写名\t2026-11-15\t自营\t\t企图覆写备注',
      'alice_ai\t成员甲\tAI\t重复号\t\t\t\t重复测试',
      'ref_bench\t成员丙\t资讯\t冲突对标\t\t\t\t',
      'bad handle!!\t\t\t空缺字段\t2026-99-99\t\t坏状态\t',
    ].join('\n');

    const pre = previewTeamImport(db, tsv, { selfOwnerName: '成员甲', now });
    assert.equal(pre.summary.createCount, 4);
    assert.equal(pre.summary.linkPersonalCount, 1);
    assert.equal(pre.summary.duplicateCount, 1);
    assert.equal(pre.summary.errorCount, 2);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM watchlist WHERE list='team'`).get().n, 0);

    const res = commitTeamImport(db, tsv, { selfOwnerName: '成员甲', now });
    assert.equal(res.createdHandles.length, 4);
    assert.deepEqual(res.linkedPersonalHandles, ['my_drama']);

    // 个人矩阵号保留原有 display_name / group / note，只补充 owner / tags / in_team=1
    const myRow = db.prepare('SELECT * FROM watchlist WHERE handle=?').get('my_drama');
    assert.equal(myRow.list, 'matrix');
    assert.equal(myRow.display_name, '我的短剧');
    assert.equal(myRow.group, '短剧');
    assert.equal(myRow.note, '个人原备注');
    assert.equal(myRow.owner, '成员甲');
    assert.equal(myRow.tags, '自营');

    // list='team' 强制 in_team=1
    updateTeamAccount(db, 'alice_ai', { in_team: false, owner: '成员丁', account_type: '科技', tags: '英文,头部' });
    const edited = db.prepare('SELECT * FROM watchlist WHERE handle=?').get('alice_ai');
    assert.equal(edited.in_team, 1);
    assert.equal(edited.owner, '成员丁');

    // 含 protected/archived 状态全量导出与无损复导
    updateTeamAccount(db, 'dead_acc', { status: 'archived' });
    const exported = exportTeamAccountsCsv(db, { selfOwnerName: '成员甲' });
    const rePreview = previewTeamImport(db, exported, { selfOwnerName: '成员甲', now });
    assert.equal(rePreview.summary.errorCount, 0);
    assert.equal(rePreview.summary.updateCount, 4);
    assert.equal(rePreview.summary.linkPersonalCount, 1);

    // 批量移出后可通过 health='removed' 查到归档，个人矩阵号只解绑不删
    batchUpdateTeamAccounts(db, { handles: ['bob_drama', 'my_drama'], action: 'remove' });
    const removedView = listTeamAccounts(db, { health: 'removed' });
    assert.equal(removedView.total, 1);
    assert.equal(removedView.rows[0].handle, 'bob_drama');
    assert.equal(db.prepare('SELECT list, enabled, in_team FROM watchlist WHERE handle=?').get('my_drama').in_team, 0);
    assert.equal(db.prepare('SELECT enabled FROM watchlist WHERE handle=?').get('my_drama').enabled, 1);

    // 550 个账号导出不截断（修复原 500 条上限 Bug）
    const bulkLines = ['handle,owner,account_type'];
    for (let i = 1; i <= 550; i += 1) bulkLines.push(`bulk_acc_${i},成员戊,短剧`);
    commitTeamImport(db, bulkLines.join('\n'), { now });
    const bulkCsv = exportTeamAccountsCsv(db, { owner: '成员戊' });
    const bulkRows = bulkCsv.trim().split(/\r?\n/).slice(1);
    assert.equal(bulkRows.length, 550);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('端到端个人版零污染验收：导入带帖子与快照的团队号后，个人大屏/矩阵/曲线/暂停/短剧表/周报/个人MCP全口径不变', async () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-05T10:00:00+08:00');
  const postTime = '2026-12-02T06:00:00Z';
  const prevWeekTime = '2026-11-26T06:00:00Z';
  try {
    // 1. 写入 1 个个人矩阵号 + 1 个个人对标号 + 各自帖子与快照
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('my_one', 'matrix', '短剧', '我的短剧', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('bench_one', 'benchmark', '对标', '对标号', 1, 'ok', ?, 'test')`).run(now.toISOString());
    const addSnapAcc = db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES (?, 'r1', 'A', ?, ?, 'ok')`);
    const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, ?, 'original', ?, ?, ?, ?, ?)`);
    const addPostSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES (?, 'r1', 'A', ?, ?, 10)`);

    addSnapAcc.run('my_one', postTime, 1000);
    addPost.run('pm1', 'my_one', postTime, '个人帖', 'https://x.com/my_one/status/pm1', postTime, postTime);
    addPostSnap.run('pm1', postTime, 5000);
    addPost.run('pm_wk', 'my_one', prevWeekTime, '个人上周帖', 'https://x.com/my_one/status/pm_wk', prevWeekTime, prevWeekTime);
    addPostSnap.run('pm_wk', prevWeekTime, 3000);

    // 记录导入团队账号前的全部个人版基线
    const beforePosts = loadPosts(db, now, { days: 30 }).length;
    const beforeBundle = loadMatrixBundle(db, now);
    const beforeCurves = Object.keys(loadAccountCurves(db, now));
    const beforePaused = loadPausedAccounts(db, now).length;
    const beforeDramaSnaps = dramaSnapshotRows(db).length;
    const beforeWeekReport = buildReport(db, 'week', now);
    const beforeMcp = await executeTool('get_matrix_overview', { range: '30d' }, { db, dataDir: dir, now });

    // 2. 注入 2 个队友账号（1 个正常短剧大爆款 + 1 个暂搁），带百万曝光帖子与粉丝快照
    addTeamAccount(db, { handle: 'mate_viral', owner: '成员乙', account_type: '短剧', display_name: '队友爆款号', status: 'ok' }, { now });
    addTeamAccount(db, { handle: 'mate_paused', owner: '成员乙', account_type: '短剧', display_name: '队友暂搁号', status: 'paused' }, { now });
    addSnapAcc.run('mate_viral', postTime, 999999);
    addPost.run('pt1', 'mate_viral', postTime, '队友百万爆款', 'https://x.com/mate_viral/status/pt1', postTime, postTime);
    addPostSnap.run('pt1', postTime, 8888888);
    addPost.run('pt_wk', 'mate_viral', prevWeekTime, '队友上周百万爆款', 'https://x.com/mate_viral/status/pt_wk', prevWeekTime, prevWeekTime);
    addPostSnap.run('pt_wk', prevWeekTime, 6666666);

    // 3. 断言全部个人版视图 0 污染
    assert.equal(loadPosts(db, now, { days: 30 }).length, beforePosts);
    assert.equal(loadPosts(db, now, { days: 30, includeTeam: true }).length, beforePosts + 2);
    const afterBundle = loadMatrixBundle(db, now);
    assert.equal(afterBundle['7d'].rows.length, beforeBundle['7d'].rows.length);
    assert.equal(afterBundle['7d'].summary.impressions, beforeBundle['7d'].summary.impressions);
    assert.equal(afterBundle['30d'].summary.impressions, beforeBundle['30d'].summary.impressions);
    assert.deepEqual(Object.keys(loadAccountCurves(db, now)), beforeCurves);
    assert.equal(loadPausedAccounts(db, now).length, beforePaused);
    assert.equal(dramaSnapshotRows(db).length, beforeDramaSnaps);
    const afterWeekReport = buildReport(db, 'week', now);
    assert.equal(afterWeekReport.impressions, beforeWeekReport.impressions);
    const afterMcp = await executeTool('get_matrix_overview', { range: '30d' }, { db, dataDir: dir, now });
    assert.equal(afterMcp.summary.impressions, beforeMcp.summary.impressions);
    assert.equal(afterMcp.accounts.length, beforeMcp.accounts.length);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('健壮性回归：个人矩阵号防误停用、abnormal/removed 角标口径一致、team 定时采集不丢时段且进 plist', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-05T10:00:00+08:00');
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, in_team, updated_at, updated_by) VALUES ('my_safe', 'matrix', '短剧', '我的矩阵', 1, 'ok', 1, ?, 'test')`).run(now.toISOString());
    addTeamAccount(db, { handle: 'tm_warm_abn', owner: '成员甲', account_type: 'AI', status: 'warming' }, { now });
    db.prepare(`UPDATE watchlist SET search_visible = 0 WHERE handle = 'tm_warm_abn'`).run();
    addTeamAccount(db, { handle: 'tm_to_remove', owner: '成员乙', account_type: '资讯', status: 'ok' }, { now });
    batchUpdateTeamAccounts(db, { action: 'remove', handles: ['tm_to_remove', 'tm_to_remove'] }, { now });

    // 1. 禁止团队侧把个人矩阵号置为 paused/archived/removed，避免污染个人版
    assert.throws(() => updateTeamAccount(db, 'my_safe', { status: 'paused' }, { now }), /个人矩阵号/);
    assert.throws(() => updateTeamAccount(db, 'my_safe', { status: 'removed' }, { now }), /移出团队/);
    assert.throws(() => updateTeamAccount(db, 'tm_warm_abn', { status: 'removed' }, { now }), /移出团队/);

    const badImport = previewTeamImport(db, 'handle,owner,account_type,status\nmy_safe,我,短剧,paused\ntm_new_x,成员甲,AI,removed\n', { now });
    assert.equal(badImport.summary.errorCount, 2);

    // 批量修改包含个人矩阵号设为 paused 时，不污染个人矩阵号
    batchUpdateTeamAccounts(db, { action: 'edit', handles: ['my_safe', 'tm_warm_abn'], status: 'paused' }, { now });
    const myRow = db.prepare(`SELECT status, enabled FROM watchlist WHERE handle='my_safe'`).get();
    assert.equal(myRow.status, 'ok');
    assert.equal(myRow.enabled, 1);

    // 恢复 tm_warm_abn 为 warming 验证 abnormal 与 removed 角标在默认 all Tab 下均精准
    updateTeamAccount(db, 'tm_warm_abn', { status: 'warming' }, { now });
    const allView = listTeamAccounts(db, { health: 'all' });
    assert.equal(allView.counts.warming, 1);
    assert.equal(allView.counts.abnormal, 1);
    assert.equal(allView.counts.removed, 1);
    const abnView = listTeamAccounts(db, { health: 'abnormal' });
    assert.equal(abnView.total, 1);
    assert.equal(abnView.rows[0].handle, 'tm_warm_abn');

    // 2. 团队定时采集时段保存不丢失，且写入 launchd plist
    writeSyncSchedule(dir, { matrix: ['09:30', '21:30'], benchmark: ['10:00'], team: ['11:00', '22:00'] });
    const afterPartial = writeSyncSchedule(dir, { matrix: ['09:00', '21:00'], benchmark: ['10:00'] });
    assert.deepEqual(afterPartial.team, ['11:00', '22:00']);
    const plist = syncPlist({ dataDir: dir, appRoot: dir, port: 8799, twitterBin: '/usr/local/bin/twitter' }, readSyncSchedule(dir));
    assert.match(plist, /<key>Hour<\/key>\s*<integer>11<\/integer>\s*<key>Minute<\/key>\s*<integer>5<\/integer>/);
    assert.match(plist, /<key>Hour<\/key>\s*<integer>22<\/integer>\s*<key>Minute<\/key>\s*<integer>5<\/integer>/);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
