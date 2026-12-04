import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { ingestRun } from '../lib/ingest.mjs';
import { loadMatrixBundle, loadPosts } from '../lib/matrix-query.mjs';
import { buildPlan, writePlan } from '../lib/plan.mjs';

test('ingest 自动回填账号名称但不覆盖已有手工名称', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-name-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-03T12:00:00.000Z');
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('AlpitJ', 'matrix', '短剧', '', 1, 'pending', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('CustomOne', 'matrix', '真人', '我的自定义名', 1, 'pending', ?, 'test')`).run(now.toISOString());

    const plan = buildPlan({ db, now, list: 'matrix', force: true });
    writePlan(dir, plan);
    const rawDir = path.join(dir, 'raw', plan.run_id);
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(rawDir, '01.json'), JSON.stringify({
      data: [
        { id: '1', username: 'AlpitJ', name: '同频短剧', protected: false, public_metrics: { followers_count: 7, following_count: 5, tweet_count: 10 } },
        { id: '2', username: 'CustomOne', name: '原英文名', protected: false, public_metrics: { followers_count: 20, following_count: 3, tweet_count: 5 } },
      ],
    }));
    fs.writeFileSync(path.join(rawDir, '02.json'), JSON.stringify({ data: [] }));
    fs.writeFileSync(path.join(rawDir, '03.json'), JSON.stringify({ data: [] }));

    ingestRun({ db, dataDir: dir, runId: plan.run_id, plan });
    assert.equal(db.prepare(`SELECT display_name FROM watchlist WHERE handle='AlpitJ'`).get().display_name, '同频短剧');
    assert.equal(db.prepare(`SELECT display_name FROM watchlist WHERE handle='CustomOne'`).get().display_name, '我的自定义名');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadMatrixBundle 支持当天/近7天/近30天统计范围、汇总与趋势', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-bundle-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-03T15:00:00.000Z'); // 上海时间 2026-12-03 23:00
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('a1', 'matrix', '短剧', '越界短剧', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('b1', 'matrix', '真人', '松开的领带', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('a1', 'r1', 'A', ?, 1000, 'ok')`).run(now.toISOString());
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('b1', 'r1', 'A', ?, 50, 'ok')`).run(now.toISOString());

    const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?,?, 'original', ?, ?, ?, ?, ?)`);
    const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'r1', 'A', ?, ?, ?, 0, 0, 0, 0)`);

    // 当天帖（上海 12-03 10:00）
    addPost.run('p-today', 'a1', '2026-12-03T02:00:00.000Z', '今天剧集', 'https://x.com/a1/status/1', now.toISOString(), now.toISOString());
    addSnap.run('p-today', now.toISOString(), 1000, 50);
    // 5 天前帖（在 7d 和 30d 内，不在 1d 内）
    addPost.run('p-5d', 'b1', '2026-11-28T02:00:00.000Z', '五天前', 'https://x.com/b1/status/2', now.toISOString(), now.toISOString());
    addSnap.run('p-5d', now.toISOString(), 2000, 100);
    // 20 天前帖（仅在 30d 内）
    addPost.run('p-20d', 'a1', '2026-11-13T02:00:00.000Z', '二十天前', 'https://x.com/a1/status/3', now.toISOString(), now.toISOString());
    addSnap.run('p-20d', now.toISOString(), 5000, 250);

    // 再加一个对标大号：不得污染自有矩阵 summary 与自有趋势，应独立统计到 benchmarkSummary
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('bench1', 'benchmark', '对标参考', '对标大号', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('bench1', 'r1', 'A', ?, 99999, 'ok')`).run(now.toISOString());
    addPost.run('p-bench', 'bench1', '2026-12-03T02:30:00.000Z', '对标爆款', 'https://x.com/bench1/status/9', now.toISOString(), now.toISOString());
    addSnap.run('p-bench', now.toISOString(), 500000, 10000);

    const posts = loadPosts(db, now);
    assert.equal(posts.length, 4);
    assert.equal(posts.find(p => p.postId === 'p-today').displayName, '越界短剧');
    assert.equal(posts.find(p => p.postId === 'p-today').engagementRate, 5);

    const bundle = loadMatrixBundle(db, now, posts);
    assert.equal(bundle['1d'].trend.length, 24);
    assert.equal(bundle['7d'].trend.length, 7);
    assert.equal(bundle['30d'].trend.length, 30);

    // 自有 summary 严格不含对标大号
    assert.equal(bundle['1d'].summary.posts, 1);
    assert.equal(bundle['1d'].summary.impressions, 1000);
    assert.equal(bundle['7d'].summary.posts, 2);
    assert.equal(bundle['7d'].summary.impressions, 3000);
    assert.equal(bundle['30d'].summary.posts, 3);
    assert.equal(bundle['30d'].summary.impressions, 8000);
    assert.equal(bundle['30d'].summary.followers, 1050);
    assert.equal(bundle['30d'].summary.engagementRate, 5);
    assert.equal(bundle['30d'].summary.groups.length, 2);

    // 对标独立汇总正确
    assert.equal(bundle['7d'].benchmarkSummary.accounts, 1);
    assert.equal(bundle['7d'].benchmarkSummary.followers, 99999);
    assert.equal(bundle['7d'].benchmarkSummary.impressions, 500000);

    // 趋势桶带每日分账号发帖与曝光明细（仅自有号）
    const todayBucket = bundle['7d'].trend.find(b => b.key === '2026-12-03');
    assert.equal(todayBucket.impressions, 1000);
    assert.equal(todayBucket.accounts.length, 1);
    assert.equal(todayBucket.accounts[0].displayName, '越界短剧');
    assert.equal(todayBucket.accounts[0].posts, 1);
    assert.equal(todayBucket.accounts[0].impressions, 1000);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
