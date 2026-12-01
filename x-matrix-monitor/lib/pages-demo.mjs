// 给矩阵页、帖子明细和系统页准备假数据。不是现场拉取。
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db.mjs';

const ACCOUNTS = [
  { handle: 'joutigerkill', group: '真人', followers: 1280, before: 1100, hoursAgo: 1 },
  { handle: 'AlpitJ', group: '短剧', followers: 6, before: 4, hoursAgo: 2 },
  { handle: 'huxtable_will', group: '真人', followers: 860, before: 790, hoursAgo: 1 },
  { handle: 'CarolJWinkler', group: '真人', followers: 640, before: 600, hoursAgo: 30 },
];

export function loadPagesDemo(dataDir, now = new Date()) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(path.join(dataDir, 'monitor.db'));
  const insertAccount = db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, status_since, user_id, updated_at, updated_by)
    VALUES (?, 'matrix', ?, '', 1, '', ?, ?, ?, ?, ?, 'demo')`);
  const insertSnap = db.prepare(`INSERT INTO account_snapshots (handle, user_id, run_id, source, fetched_at, followers, following, tweet_count, status) VALUES (?,?,?,?,?,?,?,?,?)`);
  ACCOUNTS.forEach((account, index) => {
    const at = new Date(now.getTime() - account.hoursAgo * 3600e3).toISOString();
    const past = new Date(now.getTime() - 7 * 864e5 - account.hoursAgo * 3600e3).toISOString();
    insertAccount.run(account.handle, account.group, 'ok', '', null, String(100 + index), at);
    insertSnap.run(account.handle, String(100 + index), 'demo-base', 'A', past, account.before, 10, 20, 'ok');
    insertSnap.run(account.handle, String(100 + index), 'demo-now', 'A', at, account.followers, 10, 20, 'ok');
  });
  insertAccount.run('bannedacct', '短剧', 'dead', '已封禁', now.toISOString(), '199', now.toISOString());

  const posts = [
    ['p-abs', 'joutigerkill', 250000, 40, 2, 1, 0, 3],
    ['p-plain', 'joutigerkill', 3200, 4, 0, 1, 0, 0],
    ['p-rel', 'AlpitJ', 22000, 6, 1, 0, 0, 1],
    ['p-a', 'AlpitJ', 1000, 1, 0, 0, 0, 0],
    ['p-b', 'AlpitJ', 2000, 1, 0, 0, 0, 0],
    ['p-c', 'AlpitJ', 3000, 1, 0, 0, 0, 0],
    ['p-d', 'AlpitJ', 4000, 1, 0, 0, 0, 0],
    ['p-miss', 'huxtable_will', null, null, null, null, null, null],
  ];
  const insertPost = db.prepare(`INSERT INTO posts (post_id, handle, user_id, kind, created_at, text, url, conversation_id, first_seen, last_fetched) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const insertPostSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  posts.forEach((post, index) => {
    const [id, handle, impressions, likes, reposts, replies, quotes, bookmarks] = post;
    const created = new Date(now.getTime() - (index + 1) * 864e5).toISOString();
    insertPost.run(id, handle, '1', 'original', created, `${handle} 的帖子 ${index + 1}`, `https://x.com/${handle}/status/${id}`, id, created, now.toISOString());
    insertPostSnap.run(id, 'demo-posts', 'A', now.toISOString(), impressions, likes, reposts, replies, quotes, bookmarks);
  });
  db.prepare(`INSERT INTO runs (run_id, source, lists, started_at, finished_at, calls, accounts_ok, accounts_failed, posts_seen, posts_kept, quota_day_left, status, note, slot, slots)
    VALUES ('demo-morning','A','["matrix"]',?,?,11,4,1,20,8,860,'ok','矩阵早间',?,?)`).run(
    new Date(now.getTime() - 3 * 3600e3).toISOString(),
    new Date(now.getTime() - 3 * 3600e3).toISOString(),
    'demo-morning',
    '["demo-morning"]',
  );
  fs.writeFileSync(path.join(dataDir, 'quota.json'), `${JSON.stringify({ day_left: 860, minute_left: 18, updated_at: now.toISOString() }, null, 2)}\n`);
  fs.writeFileSync(path.join(dataDir, 'watchlist.conflict-20261130T120000Z.csv'), 'handle,list,group,display_name,enabled,note\r\nconflicted,matrix,真人,,1,文件里的改动\r\n');
  fs.writeFileSync(path.join(dataDir, 'notices.json'), `${JSON.stringify([{ level: 'warn', code: 'watchlist-conflict', text: '名单 CSV 和页面同时改过，已按数据库为准。另一份改动在 watchlist.conflict-20261130T120000Z.csv' }], null, 2)}\n`);
  db.close();
}
