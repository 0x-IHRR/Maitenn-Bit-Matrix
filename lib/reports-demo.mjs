// 给日报、周报、月报准备假数据。不是现场拉取。
import path from 'node:path';
import { openDatabase } from './db.mjs';
import { addDays } from './review.mjs';
import { periodBounds, rebuildReports } from './reports.mjs';

const ACCOUNTS = [
  ['abdallahmbasha8', '蓝色短剧', '短剧', '958109154283020299'],
  ['AlpitJ', '同频短剧', '短剧', '959093782745579520'],
  ['Abhinan94937301', '天菜看剧', '短剧', '954030361389891584'],
  ['abdullsmart1', '越界短剧', '短剧', '961828323180519424'],
  ['joutigerkill', '健身房的他', '真人', '1971501042'],
  ['nosnap', '没快照', '真人', '42'],
];

function at(ymd, hour, minute = 0) {
  return new Date(`${ymd}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`).toISOString();
}

export function loadReportsDemo(dataDir, now = new Date()) {
  const db = openDatabase(path.join(dataDir, 'monitor.db'));
  const day = periodBounds('day', now);
  const week = periodBounds('week', now);
  const month = periodBounds('month', now);
  const insertAccount = db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, status, user_id, updated_at, updated_by) VALUES (?, 'matrix', ?, ?, 1, '', 'ok', ?, ?, 'demo')`);
  for (const [handle, name, group, userId] of ACCOUNTS) insertAccount.run(handle, group, name, userId, now.toISOString());
  db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, status_detail, user_id, updated_at, updated_by) VALUES ('bannedacct','matrix','真人','已封禁号',1,'dead','已封禁','99',?, 'demo')`).run(now.toISOString());
  const snap = db.prepare(`INSERT INTO account_snapshots (handle, user_id, run_id, source, fetched_at, followers, status) VALUES (?, ?, 'demo', 'A', ?, ?, 'ok')`);
  const points = [
    [addDays(month.from, -1), 12, 40],
    [addDays(month.until, -1), 18, 50],
    [addDays(week.from, -1), 12, 55],
    [addDays(week.until, -1), 18, 62],
    [addDays(day.from, -1), 12, 68],
    [addDays(day.until, -1), 18, 74],
  ];
  for (const [handle, , , userId] of ACCOUNTS) {
    if (handle === 'nosnap') {
      snap.run(handle, userId, at(day.from, 18), 74);
      continue;
    }
    points.forEach((point, index) => snap.run(handle, userId, at(point[0], point[1], index),  point[2] + index));
  }
  const post = db.prepare(`INSERT INTO posts (post_id, handle, user_id, kind, created_at, text, url, first_seen, last_fetched) VALUES (?,?,?,?,?,?,?,?,?)`);
  const metric = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'demo', 'A', ?, ?, ?, ?, ?, ?, ?)`);
  const add = (id, handle, kind, when, text, impressions, likes = 1) => {
    post.run(id, handle, '1', kind, when, text, `https://x.com/${handle}/status/${id}`, when, now.toISOString());
    metric.run(id, now.toISOString(), impressions, likes, 0, 0, 0, 0);
  };
  const yesterday = at(day.from, 12);
  add('d-abs', 'abdallahmbasha8', 'original', yesterday, '蓝色短剧 超过 20 万', 250001, 40);
  add('d-rel', 'AlpitJ', 'original', yesterday, '同频短剧 相对爆款', 22000, 6);
  add('d-a', 'AlpitJ', 'original', yesterday, '同频 1', 1000, 1);
  add('d-b', 'AlpitJ', 'original', yesterday, '同频 2', 2000, 1);
  add('d-c', 'AlpitJ', 'original', yesterday, '同频 3', 3000, 1);
  add('d-d', 'AlpitJ', 'original', yesterday, '同频 4', 4000, 1);
  add('d-exact', 'abdullsmart1', 'original', yesterday, '刚好 20 万', 200000, 2);
  add('d-miss', 'Abhinan94937301', 'original', yesterday, '浏览没取到', null, null);
  add('d-quote', 'joutigerkill', 'quote', yesterday, '真人引用', 8000, 3);
  add('d-none', 'nosnap', 'original', yesterday, '没有开始快照', null, null);
  add('w-extra', 'abdallahmbasha8', 'self_reply', at(addDays(week.from, 1), 15), '周内串推', 5000, 1);
  add('m-abs', 'abdallahmbasha8', 'original', at(addDays(month.from, 10), 12), '上月超过 20 万', 210000, 9);
  add('prev', 'joutigerkill', 'original', at(addDays(day.from, -1), 12), '上一天', 100, 1);
  rebuildReports(db, now);
  db.close();
}
