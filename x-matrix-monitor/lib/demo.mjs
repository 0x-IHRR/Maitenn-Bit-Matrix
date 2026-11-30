// 用夹具走一遍 plan → 原始 JSON → ingest，给矩阵页看数。数字是夹具，不是现场拉取。
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db.mjs';
import { ingestRun } from './ingest.mjs';
import { buildPlan, writePlan } from './plan.mjs';

export const DEMO_ACCOUNTS = [
  { handle: 'joutigerkill', user_id: '111', group: '真人', followers: 1280, before: 1100 },
  { handle: 'huxtable_will', user_id: '222', group: '真人', followers: 860, before: 790 },
  { handle: 'CarolJWinkler', user_id: '333', group: '真人', followers: 640, before: 600 },
  { handle: 'abdallahmbasha8', user_id: '444', group: '短剧', followers: 96, before: 70 },
  { handle: 'AlpitJ', user_id: '959093782745579520', group: '短剧', followers: 6, before: 4 },
  { handle: 'Abhinan94937301', user_id: '666', group: '短剧', followers: 41, before: 30 },
  { handle: 'abdullsmart1', user_id: '777', group: '短剧', followers: 18, before: 12 },
];

function userBody(accounts, field) {
  return {
    data: accounts.map(account => ({
      id: account.user_id,
      name: account.handle,
      username: account.handle,
      protected: false,
      public_metrics: { followers_count: account[field], following_count: 10, tweet_count: 20 },
    })),
  };
}

function tweet(account, index, now) {
  const created = new Date(now.getTime() - (index + 1) * 864e5).toISOString();
  const id = String(BigInt(account.user_id) * 1000n + BigInt(index + 1));
  const impressions = 100 + index * 80 + Number(String(account.user_id).slice(-2));
  return {
    id,
    text: `${account.handle} 的公开帖 ${index + 1}`,
    created_at: created,
    author_id: account.user_id,
    conversation_id: id,
    public_metrics: { impression_count: impressions, like_count: index + 1, retweet_count: 0, reply_count: 0, quote_count: 0, bookmark_count: 0 },
  };
}

function postsBody(account, now) {
  const own = [tweet(account, 0, now), tweet(account, 2, now)];
  if (account.handle === 'AlpitJ') {
    own[0] = {
      id: '2126703915400102222',
      text: '公开示例帖',
      created_at: new Date(now.getTime() - 2 * 864e5).toISOString(),
      author_id: account.user_id,
      conversation_id: '2126703915400102222',
      public_metrics: { impression_count: 172, like_count: 3, retweet_count: 1, reply_count: 0, quote_count: 0, bookmark_count: 1 },
    };
  }
  if (account.handle === 'joutigerkill') {
    own[1] = {
      ...own[1],
      referenced_tweets: [{ type: 'quoted', id: '9001' }],
    };
  }
  return { data: own, meta: { result_count: own.length } };
}

function seedWatchlist(db, now) {
  const insert = db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, user_id, status, updated_at, updated_by)
    VALUES (?, 'matrix', ?, '', 1, '', ?, 'ok', ?, 'demo')`);
  for (const account of DEMO_ACCOUNTS) insert.run(account.handle, account.group, account.user_id, now.toISOString());
}

function writeRaw(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), `${JSON.stringify(body, null, 2)}\n`);
}

export function loadDemo(dataDir, now = new Date()) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(path.join(dataDir, 'monitor.db'));
  const already = db.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
  if (already) {
    db.close();
    throw new Error('数据库里已经有帖子。请换一个空的数据目录。');
  }
  try { return loadInto(db, dataDir, now); }
  finally { db.close(); }
}

function loadInto(db, dataDir, now) {
  seedWatchlist(db, now);
  const past = new Date(now.getTime() - 7 * 864e5);
  const baseline = {
    schema: 'x-plan/v1',
    run_id: 'demo-baseline',
    source: 'A',
    lists: ['matrix'],
    generated_at: past.toISOString(),
    slot: 'demo-baseline',
    action: 'run',
    accounts: DEMO_ACCOUNTS.map(account => ({ handle: account.handle, user_id: account.user_id, list: 'matrix', group: account.group, display_name: '' })),
    skipped_accounts: [],
    calls: [{ seq: 1, call: 'get_users_by_usernames', save_as: '01.json', args: { usernames: DEMO_ACCOUNTS.map(account => account.handle) } }],
  };
  const baselineDir = path.join(dataDir, 'raw', baseline.run_id);
  writeRaw(baselineDir, { '01.json': userBody(DEMO_ACCOUNTS, 'before') });
  writePlan(dataDir, baseline);
  ingestRun({ db, dataDir, plan: baseline, rawDir: baselineDir, fetchedAt: past.toISOString() });

  const plan = buildPlan({ db, now, list: 'matrix', dayLeft: 900, force: true });
  writePlan(dataDir, plan);
  const files = {};
  for (const call of plan.calls) {
    if (call.call === 'get_users_by_usernames') files[call.save_as] = userBody(DEMO_ACCOUNTS, 'followers');
    if (call.call === 'get_users_posts') {
      const account = DEMO_ACCOUNTS.find(item => item.handle.toLowerCase() === call.handle.toLowerCase());
      files[call.save_as] = postsBody(account, now);
    }
  }
  const rawDir = path.join(dataDir, 'raw', plan.run_id);
  writeRaw(rawDir, files);
  const result = ingestRun({ db, dataDir, plan, rawDir, fetchedAt: now.toISOString() });
  return { plan, result };
}
