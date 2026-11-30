import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { exportDramaSheet } from '../lib/drama-sheet.mjs';
import { ingestLegacy } from '../lib/legacy.mjs';
import { loadMatrix } from '../lib/matrix-query.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-legacy-'));
}

function write(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  return file;
}

function snapshot(asOf, accounts) {
  return { as_of: asOf, accounts };
}

test('历史帖记为 legacy 且不计入发帖，转发丢掉，封禁两次标成已封禁，陌生人不会进名单', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, fail_streak, updated_at, updated_by) VALUES ('alpha_1','matrix','真人','',1,'pending',0,'2026-11-01T00:00:00.000Z','test')`).run();
    db.prepare(`INSERT INTO watchlist (handle, list, "group", enabled, status, fail_streak, updated_at, updated_by) VALUES ('beta_1','matrix','真人',1,'ok',0,'2026-11-01T00:00:00.000Z','test')`).run();
    const first = write(dir, 'a.json', snapshot('2026-11-23T12:00:00+08:00', [
      {
        username: 'alpha_1', id: '101', name: '甲', followers_count: 4,
        latest_post: { id: '9001', created_at: '2026-11-23T10:00:00+08:00', impression_count: 8, like_count: 1, is_repost: false },
      },
      {
        username: 'beta_1', id: '102', followers_count: 2, status: 'suspended', error: 'User has been suspended: [102].', posts: [],
      },
    ]));
    const second = write(dir, 'b.json', snapshot('2026-11-24T12:00:00+08:00', [
      {
        username: 'alpha_1', id: '101', name: '甲', followers_count: 6,
        posts: [
          { id: '9001', created_at: '2026-11-23T02:00:00.000Z', impression_count: 11, like_count: 1, is_repost: false },
          { id: '9002', created_at: '2026-11-24T02:00:00.000Z', impression_count: 3, is_repost: true },
        ],
      },
      { username: 'beta_1', id: '102', status: 'suspended', error: 'User has been suspended: [102].', followers_count: null, posts: [] },
      { username: 'stranger_1', id: '103', status: 'suspended', error: 'User has been suspended: [103].', posts: [] },
    ]));
    const same = write(dir, 'a-copy.json', JSON.parse(fs.readFileSync(first, 'utf8')));
    const csv = write(dir, 'fans.csv', 'date,time,account,user id,followers\n2026-11-30,15:32,甲 @alpha_1,101,9\n');
    const stats = ingestLegacy({ db, files: [second, first, same, csv] });
    assert.equal(stats.accountSnapshots, 6);
    assert.equal(stats.accountDuplicates, 2);
    assert.equal(stats.legacyPosts, 1);
    assert.equal(stats.repostsDropped, 1);
    assert.equal(stats.postSnapshots, 2);
    assert.equal(db.prepare(`SELECT kind FROM posts WHERE post_id='9001'`).get().kind, 'legacy');
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE post_id='9002'`).get().n, 0);
    assert.equal(db.prepare(`SELECT source, fetched_at, followers FROM account_snapshots WHERE handle='alpha_1' ORDER BY fetched_at`).all()[0].source, 'legacy');
    assert.equal(db.prepare(`SELECT fetched_at FROM account_snapshots WHERE handle='alpha_1' AND followers=4`).get().fetched_at, '2026-11-23T04:00:00.000Z');
    assert.equal(db.prepare(`SELECT fetched_at FROM post_snapshots WHERE post_id='9001' ORDER BY fetched_at LIMIT 1`).get().fetched_at, '2026-11-23T04:00:00.000Z');
    const matrix = loadMatrix(db, new Date('2026-11-30T08:00:00.000Z'));
    assert.equal(matrix.find(row => row.handle === 'alpha_1').posts7, 0);
    assert.equal(matrix.find(row => row.handle === 'alpha_1').source, 'legacy');
    assert.equal(db.prepare(`SELECT status, status_detail FROM watchlist WHERE handle='beta_1'`).get().status, 'dead');
    assert.equal(db.prepare(`SELECT status_detail FROM watchlist WHERE handle='beta_1'`).get().status_detail, '已封禁');
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM watchlist WHERE handle='stranger_1'`).get().n, 0);
    assert.equal(db.prepare(`SELECT followers FROM account_snapshots WHERE handle='stranger_1'`).get() == null, false);
    const again = ingestLegacy({ db, files: [first, second, same, csv] });
    assert.equal(again.accountSnapshots, 0);
    assert.equal(again.legacyPosts, 0);
    assert.equal(again.postSnapshots, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_snapshots').get().n, 6);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_snapshots').get().n, 2);
    assert.equal(db.prepare(`SELECT status FROM watchlist WHERE handle='beta_1'`).get().status, 'dead');
    const before = db.prepare('SELECT COUNT(*) AS n FROM account_snapshots').get().n;
    const preview = ingestLegacy({ db, files: [first], dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.accountSnapshots, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_snapshots').get().n, before);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('周表里的粉丝快照按上海时间入库，重复的时间点只留一条', () => {
  const dir = tempDir();
  const source = openDatabase(path.join(dir, 'source.db'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    source.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('alpha_1','matrix','短剧','甲',1,'ok','2026-11-30T00:00:00.000Z','test')`).run();
    source.prepare(`INSERT INTO account_snapshots (handle, user_id, run_id, source, fetched_at, followers, status) VALUES ('alpha_1','101','demo','A','2026-11-30T07:32:00.000Z',12,'ok')`).run();
    const file = path.join(dir, 'sheet.xlsx');
    exportDramaSheet({ db: source, file, now: new Date('2026-12-07T06:00:00.000Z') });
    db.prepare(`INSERT INTO watchlist (handle, list, "group", enabled, status, updated_at, updated_by) VALUES ('alpha_1','matrix','短剧',1,'ok','2026-11-01T00:00:00.000Z','test')`).run();
    const stats = ingestLegacy({ db, files: [file, file] });
    assert.equal(stats.accountDuplicates >= 1, true);
    assert.equal(db.prepare(`SELECT followers, source, fetched_at FROM account_snapshots WHERE handle='alpha_1' AND followers=12`).get().fetched_at, '2026-11-30T07:32:00.000Z');
    const again = ingestLegacy({ db, files: [file] });
    assert.equal(again.accountSnapshots, 0);
  } finally { source.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
