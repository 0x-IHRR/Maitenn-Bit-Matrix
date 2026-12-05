import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { dramaWeekRows, exportDramaSheet, readDramaSheet, WEEK_COLUMNS } from '../lib/drama-sheet.mjs';
import { buildReport, dramaViralText, periodBounds, periodLabel } from '../lib/reports.mjs';

const NOW = new Date('2026-11-30T06:00:00.000Z');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-report-'));
}

function account(db, handle, group, name = '') {
  db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES (?, 'matrix', ?, ?, 1, 'ok', ?, 'test')`).run(handle, group, name, NOW.toISOString());
}

function post(db, id, handle, when, impressions, kind = 'original') {
  db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?,?,?,?,?,?,?,?)`).run(id, handle, kind, when, id, `https://x.com/${handle}/status/${id}`, when, when);
  db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'r', 'A', ?, ?, 1, 2, 3, 4, 5)`).run(id, when, impressions);
}

test('三种报告的窗口按上海时间取昨天、上周（周六至周五）和上个月', () => {
  assert.deepEqual(periodBounds('day', NOW), { kind: 'day', from: '2026-11-29', until: '2026-11-30' });
  assert.deepEqual(periodBounds('week', NOW), { kind: 'week', from: '2026-11-21', until: '2026-11-28' });
  assert.deepEqual(periodBounds('month', NOW), { kind: 'month', from: '2026-10-01', until: '2026-11-01' });
  assert.equal(periodLabel('2026-12-01', '2026-12-08'), '12/1–12/8');
});

test('日报、周报、月报统计发帖、浏览、两种爆款和涨粉', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    account(db, 'alpha', '真人', '甲号');
    account(db, 'beta', '短剧', '乙号');
    account(db, 'gone', '真人');
    db.prepare(`UPDATE watchlist SET status='dead', status_detail='已封禁' WHERE handle='gone'`).run();
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('alpha','r','A',?,10,'ok')`).run('2026-11-28T04:00:00.000Z');
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('alpha','r','A',?,16,'ok')`).run('2026-11-29T10:00:00.000Z');
    post(db, 'abs', 'alpha', '2026-11-29T04:00:00.000Z', 250001);
    post(db, 'quote', 'alpha', '2026-11-29T05:00:00.000Z', 100, 'quote');
    post(db, 'thread', 'alpha', '2026-11-29T06:00:00.000Z', 50, 'self_reply');
    post(db, 'drop', 'alpha', '2026-11-29T07:00:00.000Z', 999999, 'retweet');
    post(db, 'miss', 'alpha', '2026-11-29T08:00:00.000Z', null);
    post(db, 'rel', 'beta', '2026-11-29T04:00:00.000Z', 22000);
    for (const [id, views] of [['p1', 1000], ['p2', 2000], ['p3', 3000], ['p4', 4000]]) post(db, id, 'beta', '2026-11-29T09:00:00.000Z', views);
    post(db, 'exact', 'beta', '2026-11-29T11:00:00.000Z', 200000);
    post(db, 'older', 'alpha', '2026-11-28T04:00:00.000Z', 80);
    // 落在上周完整周（11/21 周六 ~ 11/27 周五）的帖子
    post(db, 'wk1', 'alpha', '2026-11-26T04:00:00.000Z', 3000);
    post(db, 'wk2', 'alpha', '2026-11-27T04:00:00.000Z', 5000);
    post(db, 'month', 'alpha', '2026-10-15T04:00:00.000Z', 210000);
    const day = buildReport(db, 'day', NOW);
    const alpha = day.rows.find(row => row.handle === 'alpha');
    const beta = day.rows.find(row => row.handle === 'beta');
    assert.equal(day.accountsOnline, 2);
    assert.equal(day.accountsDead, 1);
    assert.equal(alpha.posts.original, 2);
    assert.equal(alpha.posts.quote, 1);
    assert.equal(alpha.posts.self_reply, 1);
    assert.equal(alpha.posts.total, 4);
    assert.equal(alpha.impressions, 250001 + 100 + 50);
    assert.equal(alpha.viralAbsolute, 1);
    assert.equal(alpha.growth, 6);
    assert.equal(alpha.top.impressions, 250001);
    assert.equal(alpha.top.url, 'https://x.com/alpha/status/abs');
    assert.equal(beta.viralAbsolute, 0);
    assert.equal(beta.viralRelative, 2);
    assert.equal(beta.impressionValues.includes(200000), true);
    assert.equal(day.median, null);
    assert.equal(day.rows.find(row => row.handle === 'gone').growth, '无快照');
    const week = buildReport(db, 'week', NOW);
    assert.equal(typeof week.median, 'number');
    assert.ok(week.median > 0);
    assert.equal(week.rows.find(row => row.handle === 'alpha').posts.total, 2);
    const month = buildReport(db, 'month', NOW);
    assert.equal(month.rows.find(row => row.handle === 'alpha').viralAbsolute, 1);
    assert.equal(month.rows.find(row => row.handle === 'alpha').impressions, 210000);
    assert.equal(day.compare.impressions, (250001 + 100 + 50 + 22000 + 1000 + 2000 + 3000 + 4000 + 200000) - 80);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('周表爆款列只算超过 20 万，已有行不改，再次导出不重复', () => {
  assert.equal(dramaViralText([200000, 199999]), '否');
  assert.equal(dramaViralText([200001, 22000]), '是（1）');
  assert.equal(dramaViralText([250000, 200001]), '是（2）');
  assert.deepEqual(WEEK_COLUMNS, ['周期(统计窗口)', '账号', '当前粉丝量', '实际周浏览量', '实际周涨粉量', '实际发布数量', '当周曝光最高发布链接', '浏览量', '点赞', '转发', '评论', '收藏', '爆款(>20万)', '问题分析', '调整措施']);
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const specs = [
      ['abdallahmbasha8', '蓝色短剧', [[9020, 58], [400, 1], [147, 0]]],
      ['AlpitJ', '同频短剧', [[166, 0], [72, 0], [33, 0]]],
      ['Abhinan94937301', '天菜看剧', [[27, 1], [20, 0], [8, 0]]],
      ['abdullsmart1', '越界短剧', [[98888, 580], [899, 1]]],
    ];
    for (const [handle, name, posts] of specs) {
      account(db, handle, '短剧', name);
      posts.forEach((item, index) => post(db, `${handle}-${index}`, handle, '2026-11-24T04:00:00.000Z', item[0]));
    }
    account(db, 'person', '真人', '真人号');
    post(db, 'person-1', 'person', '2026-11-24T04:00:00.000Z', 300000);
    const rows = dramaWeekRows(db, NOW);
    assert.deepEqual(rows.map(row => row['实际周浏览量']), [9567, 271, 55, 99787]);
    assert.deepEqual(rows.map(row => row['爆款(>20万)']), ['否', '否', '否', '否']);
    assert.equal(rows[0]['实际周涨粉量'], '无快照');
    assert.equal(rows[0]['当周曝光最高发布链接'], 'https://x.com/abdallahmbasha8/status/abdallahmbasha8-0');
    const file = path.join(dir, '短剧周数据.xlsx');
    const first = exportDramaSheet({ db, file, now: NOW });
    assert.equal(first.added, 4);
    const before = readDramaSheet(file).weekly[0]['实际周浏览量'];
    post(db, 'later', 'abdallahmbasha8', '2026-11-24T08:00:00.000Z', 250000);
    const second = exportDramaSheet({ db, file, now: NOW });
    assert.equal(second.added, 0);
    const again = readDramaSheet(file);
    assert.equal(again.weekly.length, 4);
    assert.equal(again.weekly[0]['实际周浏览量'], before);
    assert.equal(again.weekly[0]['爆款(>20万)'], '否');
    const later = exportDramaSheet({ db, file, now: new Date('2026-12-07T06:00:00.000Z') });
    assert.equal(later.added, 4);
    const merged = readDramaSheet(file);
    assert.equal(merged.weekly[0]['周期(统计窗口)'], '11/21–11/28');
    assert.equal(merged.weekly[0]['爆款(>20万)'], '否');
    assert.equal(merged.weekly[4]['周期(统计窗口)'], '11/28–12/5');
    assert.equal(merged.weekly[4]['爆款(>20万)'], '否');
    const csv = fs.readFileSync(file.replace(/\.xlsx$/, '.csv'), 'utf8');
    assert.match(csv, /周期\(统计窗口\),账号/);
    assert.match(csv, /11\/21–11\/28/);
    assert.match(csv, /11\/28–12\/5/);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
