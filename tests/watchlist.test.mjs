import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { ingestRun } from '../lib/ingest.mjs';
import { activeSlot, buildPlan, SCHEDULE } from '../lib/plan.mjs';
import { startServer } from '../server.mjs';
import { addAccount, applyWatchAction, importSeed, readNotices, readSeedRows, removeAccount, setEnabled, syncWatchlist } from '../lib/watchlist.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-watch-'));
}

test('预置名单来自种子文件，重复导入不会加行', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const seed = readSeedRows();
    const wanted = ['joutigerkill', 'huxtable_will', 'caroljwinkler', 'abdallahmbasha8', 'alpitj', 'abhinan94937301', 'abdullsmart1'];
    const handles = seed.map(row => row.handle.toLowerCase());
    for (const handle of wanted) assert.equal(handles.includes(handle), true);
    assert.equal(seed.every(row => row.list === 'matrix'), true);
    importSeed(db, dir);
    importSeed(db, dir);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM watchlist').get().n, seed.length);
    assert.match(fs.readFileSync(path.join(dir, 'watchlist.csv'), 'utf8'), /AlpitJ/);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('页面可以添加、停用和移出，历史帖还在', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    addAccount(db, dir, { handle: '@Alpha_1', list: 'matrix', group: '真人', display_name: '甲', note: '备注' });
    addAccount(db, dir, { handle: 'beta', list: 'benchmark', group: '对标-甲' });
    assert.equal(db.prepare(`SELECT status, list, "group" AS g FROM watchlist WHERE handle='Alpha_1'`).get().status, 'pending');
    assert.equal(db.prepare(`SELECT list FROM watchlist WHERE handle='beta'`).get().list, 'benchmark');
    assert.throws(() => addAccount(db, dir, { handle: 'alpha_1', list: 'matrix' }), /已经在名单里/);
    assert.throws(() => addAccount(db, dir, { handle: 'bad-handle', list: 'matrix' }), /字母/);
    assert.throws(() => addAccount(db, dir, { handle: 'gamma', list: 'other' }), /名单填写不对/);
    setEnabled(db, dir, 'beta', false);
    assert.equal(db.prepare(`SELECT enabled FROM watchlist WHERE handle='beta'`).get().enabled, 0);
    assert.match(fs.readFileSync(path.join(dir, 'watchlist.csv'), 'utf8'), /beta,benchmark,对标-甲,,0,/);
    db.prepare(`INSERT INTO posts (post_id, handle, user_id, kind, created_at, text, url, first_seen, last_fetched) VALUES ('1','Alpha_1','9','original','2026-11-28T00:00:00.000Z','hi','https://x.com/Alpha_1/status/1','2026-11-28T00:00:00.000Z','2026-11-28T00:00:00.000Z')`).run();
    assert.throws(() => removeAccount(db, dir, 'Alpha_1'), /确认/);
    removeAccount(db, dir, 'Alpha_1', { confirm: true });
    const removed = db.prepare(`SELECT status, enabled FROM watchlist WHERE handle='Alpha_1'`).get();
    assert.equal(removed.status, 'removed');
    assert.equal(removed.enabled, 0);
    assert.equal(db.prepare(`SELECT text FROM posts WHERE post_id='1'`).get().text, 'hi');
    assert.equal(db.prepare(`SELECT action FROM watchlist_log WHERE handle='Alpha_1' AND action='remove'`).get().action, 'remove');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('对标号超过 120 个会被拒绝', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    for (let index = 0; index < 120; index += 1) addAccount(db, dir, { handle: `b${index}`, list: 'benchmark', group: '对标' });
    assert.throws(() => addAccount(db, dir, { handle: 'bextra', list: 'benchmark' }), /对标号已满，不能再加/);
    addAccount(db, dir, { handle: 'stillmatrix', list: 'matrix', group: '真人' });
    assert.equal(db.prepare(`SELECT handle FROM watchlist WHERE handle='stillmatrix'`).get().handle, 'stillmatrix');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CSV 改动能导回数据库，两边一起改时以数据库为准', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    addAccount(db, dir, { handle: 'alpha', list: 'matrix', group: '真人' });
    const file = path.join(dir, 'watchlist.csv');
    const exported = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, `${exported}beta,benchmark,对标-乙,乙,1,从文件\r\n`);
    const imported = syncWatchlist(db, dir);
    assert.equal(imported.action, 'import');
    assert.equal(db.prepare(`SELECT list, updated_by FROM watchlist WHERE handle='beta'`).get().updated_by, 'csv');
    const stamp = db.prepare(`SELECT updated_at FROM watchlist WHERE handle='alpha'`).get().updated_at;
    db.prepare(`UPDATE watchlist SET note='页面改的', updated_at='2099-01-01T00:00:00.000Z' WHERE handle='alpha'`).run();
    fs.writeFileSync(file, 'handle,list,group,display_name,enabled,note\r\nonlycsv,matrix,真人,,1,\r\n');
    const conflict = syncWatchlist(db, dir);
    assert.equal(conflict.action, 'conflict');
    assert.equal(fs.existsSync(conflict.file), true);
    assert.match(fs.readFileSync(file, 'utf8'), /alpha/);
    assert.equal(db.prepare(`SELECT handle FROM watchlist WHERE handle='onlycsv'`).get(), undefined);
    assert.equal(db.prepare(`SELECT note FROM watchlist WHERE handle='alpha'`).get().note, '页面改的');
    assert.notEqual(stamp, '2099-01-01T00:00:00.000Z');
    const notice = readNotices(dir).find(item => item.code === 'watchlist-conflict');
    assert.ok(notice);
    assert.match(notice.text, /名单和页面同时改过，已按数据库为准/);
    assert.doesNotMatch(notice.text, /csv/i);
    assert.doesNotMatch(notice.text, /watchlist\.conflict/);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('查无此人且知道编号时，计划里有改名查询，查到就换 handle', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, "group", enabled, status, user_id, fail_streak, updated_at, updated_by) VALUES ('oldname','matrix','真人',1,'not_found','42',1,'2026-11-29T00:00:00.000Z','test')`).run();
    db.prepare(`INSERT INTO posts (post_id, handle, user_id, kind, created_at, text, url, first_seen, last_fetched) VALUES ('77','oldname','42','original','2026-11-28T00:00:00.000Z','old','https://x.com/oldname/status/77','2026-11-28T00:00:00.000Z','2026-11-28T00:00:00.000Z')`).run();
    const plan = buildPlan({ db, now: new Date('2026-11-30T01:30:00.000Z'), list: 'matrix', dayLeft: 900, force: true });
    const lookup = plan.calls.find(call => call.call === 'get_users_by_id');
    assert.deepEqual(lookup.args.ids, ['42']);
    const raw = path.join(dir, 'raw', plan.run_id);
    fs.mkdirSync(raw, { recursive: true });
    fs.writeFileSync(path.join(raw, lookup.save_as), JSON.stringify({ data: [{ id: '42', username: 'newname', protected: false, public_metrics: { followers_count: 8, following_count: 1, tweet_count: 2 } }] }));
    ingestRun({ db, dataDir: dir, plan, rawDir: raw });
    assert.equal(db.prepare(`SELECT handle, status FROM watchlist WHERE user_id='42'`).get().handle, 'newname');
    assert.equal(db.prepare(`SELECT handle, url FROM posts WHERE post_id='77'`).get().url, 'https://x.com/newname/status/77');
    assert.match(fs.readFileSync(path.join(dir, 'watchlist.csv'), 'utf8'), /newname/);
    assert.equal(readNotices(dir).some(item => item.text.includes('@oldname') && item.text.includes('@newname')), true);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('按编号也查不到就继续累计失效', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, enabled, status, user_id, fail_streak, updated_at, updated_by) VALUES ('ghost','matrix',1,'not_found','99',1,'2026-11-29T00:00:00.000Z','test')`).run();
    const plan = {
      schema: 'x-plan/v1', run_id: 'miss', source: 'A', lists: ['matrix'], generated_at: '2026-11-30T01:30:00.000Z', slot: 'miss', action: 'run', schedule: SCHEDULE,
      accounts: [{ handle: 'ghost', user_id: '99', list: 'matrix' }], skipped_accounts: [],
      calls: [{ seq: 1, call: 'get_users_by_id', save_as: '01.json', args: { ids: ['99'] } }],
    };
    const raw = path.join(dir, 'raw', plan.run_id);
    fs.mkdirSync(raw, { recursive: true });
    fs.writeFileSync(path.join(raw, '01.json'), JSON.stringify({ errors: [{ value: '99', title: 'Not Found Error', detail: 'Could not find user', type: 'https://api.twitter.com/2/problems/resource-not-found' }] }));
    ingestRun({ db, dataDir: dir, plan, rawDir: raw });
    assert.equal(db.prepare(`SELECT status, status_detail, fail_streak FROM watchlist WHERE user_id='99'`).get().status, 'dead');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('计划里写着矩阵每天两次、对标每天一次', () => {
  assert.deepEqual(SCHEDULE, { timezone: 'Asia/Shanghai', matrix: ['09:30', '21:30'], benchmark: ['10:00'] });
  assert.equal(activeSlot(new Date('2026-11-30T01:30:00.000Z')).list, 'matrix');
  assert.equal(activeSlot(new Date('2026-11-30T01:30:00.000Z')).id.endsWith('matrix-09:30'), true);
  assert.equal(activeSlot(new Date('2026-11-30T02:00:00.000Z')).list, 'benchmark');
  assert.equal(activeSlot(new Date('2026-11-30T13:30:00.000Z')).id.endsWith('matrix-21:30'), true);
  assert.equal(activeSlot(new Date('2026-11-30T07:00:00.000Z')), null);
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const plan = buildPlan({ db, now: new Date('2026-11-30T07:00:00.000Z'), dayLeft: 900 });
    assert.equal(plan.action, 'skip');
    assert.deepEqual(plan.schedule.matrix, ['09:30', '21:30']);
    assert.deepEqual(plan.schedule.benchmark, ['10:00']);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('添加账号支持后台异步探活，成功回填昵称粉丝，失败写明原因', async () => {
  const dir = tempDir();
  const fakeRunner = async (_bin, args) => {
    const handle = args[1];
    if (handle === 'goodacc') {
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          data: { id: '42', name: '探活测试号', screenName: 'goodacc', followers: 321, protected: false },
        }),
        stderr: '',
      };
    }
    return {
      code: 1,
      stdout: JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'User not found' } }),
      stderr: '',
    };
  };
  const started = await startServer({ dataDir: dir, port: 0, probeRunner: fakeRunner });
  try {
    const headers = { cookie: `xm_key=${started.key}`, origin: `http://127.0.0.1:${started.port}`, 'content-type': 'application/json' };
    const r1 = await fetch(`http://127.0.0.1:${started.port}/api/watchlist`, {
      method: 'POST', headers, body: JSON.stringify({ action: 'add', handle: 'goodacc', list: 'matrix', group: '短剧', probe: true }),
    });
    assert.equal(r1.status, 200);
    assert.equal((await r1.json()).status, 'checking');

    const r2 = await fetch(`http://127.0.0.1:${started.port}/api/watchlist`, {
      method: 'POST', headers, body: JSON.stringify({ action: 'add', handle: 'missingacc', list: 'benchmark', probe: true }),
    });
    assert.equal(r2.status, 200);

    await new Promise(resolve => setTimeout(resolve, 120));
    const statusRes = await fetch(`http://127.0.0.1:${started.port}/api/status`, { headers: { cookie: `xm_key=${started.key}` } });
    const body = await statusRes.json();
    const good = body.watchlist.find(w => w.handle === 'goodacc');
    const miss = body.watchlist.find(w => w.handle === 'missingacc');
    assert.equal(good.status, 'ok');
    assert.equal(good.display_name, '探活测试号');
    assert.equal(miss.status, 'not_found');
    assert.equal(miss.detail.includes('查无此账号'), true);
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('接口可以添加名单', async () => {
  const dir = tempDir();
  const started = await startServer({ dataDir: dir, port: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${started.port}/api/watchlist`, {
      method: 'POST',
      headers: { cookie: `xm_key=${started.key}`, origin: `http://127.0.0.1:${started.port}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'add', handle: 'gamma', list: 'matrix', group: '真人' }),
    });
    assert.equal(response.status, 200);
    const status = await fetch(`http://127.0.0.1:${started.port}/api/status`, { headers: { cookie: `xm_key=${started.key}` } });
    const body = await status.json();
    assert.equal(body.watchlist.some(row => row.handle === 'gamma' && row.group === '真人'), true);
    const denied = await fetch(`http://127.0.0.1:${started.port}/api/watchlist`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'add', handle: 'nope', list: 'matrix' }) });
    assert.equal(denied.status, 401);
    assert.equal(applyWatchAction(started.db, dir, { action: 'remove', handle: 'gamma', confirm: true }).status, 'removed');
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('已添加账号支持在线修改类型、分组与名称并同步导出 CSV', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    addAccount(db, dir, { handle: 'AlphaEdit', list: 'matrix', group: '短剧', display_name: '原名称' });
    const r1 = applyWatchAction(db, dir, { action: 'meta', handle: 'alphaedit', list: 'benchmark' });
    assert.equal(r1.list, 'benchmark');
    assert.equal(r1.group, '对标');
    const r2 = applyWatchAction(db, dir, { action: 'meta', handle: 'AlphaEdit', group: '头部对标', display_name: '新名称' });
    assert.equal(r2.group, '头部对标');
    assert.equal(r2.display_name, '新名称');
    const r3 = applyWatchAction(db, dir, { action: 'meta', handle: 'AlphaEdit', list: 'matrix' });
    assert.equal(r3.list, 'matrix');
    assert.equal(r3.group, '头部对标');
    applyWatchAction(db, dir, { action: 'meta', handle: 'AlphaEdit', list: 'benchmark' });
    const r4 = applyWatchAction(db, dir, { action: 'meta', handle: 'AlphaEdit', list: 'matrix' });
    assert.equal(r4.group, '');
    assert.match(fs.readFileSync(path.join(dir, 'watchlist.csv'), 'utf8'), /AlphaEdit,matrix,,新名称,1,/);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM watchlist_log WHERE handle='AlphaEdit' AND action='meta'`).get().n, 5);
    assert.throws(() => applyWatchAction(db, dir, { action: 'meta', handle: 'AlphaEdit', list: 'invalid' }), /矩阵账号或对标账号/);
    removeAccount(db, dir, 'AlphaEdit', { confirm: true });
    assert.throws(() => applyWatchAction(db, dir, { action: 'meta', handle: 'AlphaEdit', group: '真人' }), /没有这个账号/);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
