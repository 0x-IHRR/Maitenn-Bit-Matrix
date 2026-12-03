import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { ingestRun } from '../lib/ingest.mjs';
import { loadMatrix } from '../lib/matrix-query.mjs';
import { buildPlan, writePlan } from '../lib/plan.mjs';
import { loadDemo } from '../lib/demo.mjs';

const NOW = new Date('2026-11-30T01:30:00.000Z');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-ingest-'));
}

function addAccount(db, handle, extra = {}) {
  db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, user_id, fail_streak, updated_at, updated_by)
    VALUES (?, 'matrix', ?, '', 1, ?, ?, ?, ?, 'test')`).run(
    handle,
    extra.group || '真人',
    extra.status || 'pending',
    extra.userId || null,
    extra.fail || 0,
    NOW.toISOString(),
  );
}

function writeJson(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(body));
}

test('格式不对的 handle 不会出现在请求里', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    addAccount(db, 'AlpitJ', { userId: '959093782745579520', group: '短剧' });
    addAccount(db, 'bad handle');
    addAccount(db, 'waytoolonghandle9');
    const plan = buildPlan({ db, now: NOW, list: 'matrix', dayLeft: 900, force: true });
    const usernames = plan.calls.find(call => call.call === 'get_users_by_usernames').args.usernames;
    assert.deepEqual(usernames, ['AlpitJ']);
    assert.deepEqual(plan.skipped_accounts.map(item => item.code), ['invalid_handle', 'invalid_handle']);
    assert.equal(plan.calls.some(call => JSON.stringify(call).includes('bad handle')), false);
    assert.equal(plan.limits.max_pages, 4);
    assert.equal(plan.limits.interval_seconds, 3);
    assert.equal(plan.limits.day_cap, 300);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('额度不够就跳过，不列出调用', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    for (let index = 0; index < 40; index += 1) addAccount(db, `user${index}`);
    const skipped = buildPlan({ db, now: NOW, list: 'matrix', dayLeft: 221, force: true });
    assert.equal(skipped.action, 'skip');
    assert.equal(skipped.reason, 'skipped:quota');
    assert.equal(skipped.calls.length, 0);
    const allowed = buildPlan({ db, now: new Date('2026-11-30T13:30:00.000Z'), list: 'matrix', dayLeft: 400, force: true });
    assert.equal(allowed.action, 'run');
    assert.equal(allowed.calls.length > 0, true);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('封号、不存在和转发不会拖垮同批里的正常账号', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    addAccount(db, 'AlpitJ', { userId: '959093782745579520', group: '短剧' });
    addAccount(db, 'gone', { userId: '55' });
    addAccount(db, 'banned', { userId: '1969603266' });
    const plan = {
      schema: 'x-plan/v1', run_id: 'batch-1', source: 'A', lists: ['matrix'], generated_at: NOW.toISOString(), slot: 'batch-1', action: 'run',
      accounts: [
        { handle: 'AlpitJ', user_id: '959093782745579520', list: 'matrix', group: '短剧' },
        { handle: 'gone', user_id: '55', list: 'matrix', group: '真人' },
        { handle: 'banned', user_id: '1969603266', list: 'matrix', group: '真人' },
      ],
      skipped_accounts: [],
      calls: [
        { seq: 1, call: 'get_users_by_usernames', save_as: '01.json', args: { usernames: ['AlpitJ', 'gone', 'banned'] } },
        { seq: 2, call: 'get_users_posts', handle: 'AlpitJ', save_as: '02.json', args: { id: '959093782745579520', max_pages: 4, exclude: ['retweets'] } },
      ],
    };
    const raw = path.join(dir, 'raw', plan.run_id);
    writeJson(path.join(raw, '01.json'), {
      data: [{ id: '959093782745579520', username: 'AlpitJ', protected: false, public_metrics: { followers_count: 6, following_count: 67, tweet_count: 18 } }],
      errors: [
        { value: 'gone', title: 'Not Found Error', detail: 'Could not find user with usernames: [gone].', type: 'https://api.twitter.com/2/problems/resource-not-found' },
        { detail: 'User has been suspended: [1969603266].', title: 'Forbidden' },
      ],
    });
    writeJson(path.join(raw, '02.json'), {
      data: [
        { id: '2126703915400102222', author_id: '959093782745579520', conversation_id: '2126703915400102222', created_at: '2026-11-28T15:45:00.000Z', text: '原创', public_metrics: { impression_count: 172, like_count: 0, retweet_count: 0, reply_count: 0, quote_count: 0, bookmark_count: 0 } },
        { id: '300', author_id: '959093782745579520', conversation_id: '300', created_at: '2026-11-28T16:00:00.000Z', text: '引用', referenced_tweets: [{ type: 'quoted', id: '1' }], public_metrics: { impression_count: 9, like_count: 1, retweet_count: 0, reply_count: 0, quote_count: 0, bookmark_count: 0 } },
        { id: '400', author_id: '959093782745579520', conversation_id: '400', created_at: '2026-11-28T16:05:00.000Z', text: '转发', referenced_tweets: [{ type: 'retweeted', id: '8' }], public_metrics: { impression_count: 0, like_count: 0, retweet_count: 233, reply_count: 4, quote_count: 0, bookmark_count: 0 } },
      ],
    });
    const first = ingestRun({ db, dataDir: dir, plan, rawDir: raw });
    assert.equal(first.dropped.retweet, 1);
    assert.equal(first.postsKept, 2);
    assert.equal(db.prepare(`SELECT kind FROM posts WHERE post_id='2126703915400102222'`).get().kind, 'original');
    assert.equal(db.prepare(`SELECT kind FROM posts WHERE post_id='300'`).get().kind, 'quote');
    assert.equal(db.prepare(`SELECT post_id FROM posts WHERE post_id='400'`).get(), undefined);
    assert.equal(db.prepare(`SELECT status FROM watchlist WHERE handle='gone'`).get().status, 'not_found');
    assert.equal(db.prepare(`SELECT status FROM watchlist WHERE handle='banned'`).get().status, 'suspended');
    assert.equal(db.prepare(`SELECT followers FROM account_snapshots WHERE handle='AlpitJ'`).get().followers, 6);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE handle='banned'`).get().n, 0);

    const again = { ...plan, run_id: 'batch-2', slot: 'batch-2', calls: plan.calls.filter(call => call.call === 'get_users_by_usernames') };
    const raw2 = path.join(dir, 'raw', again.run_id);
    writeJson(path.join(raw2, '01.json'), JSON.parse(fs.readFileSync(path.join(raw, '01.json'), 'utf8')));
    ingestRun({ db, dataDir: dir, plan: again, rawDir: raw2 });
    assert.equal(db.prepare(`SELECT status, status_detail FROM watchlist WHERE handle='banned'`).get().status, 'dead');
    assert.equal(db.prepare(`SELECT status_detail FROM watchlist WHERE handle='banned'`).get().status_detail, '已封禁');
    assert.equal(db.prepare(`SELECT status, status_detail FROM watchlist WHERE handle='gone'`).get().status_detail, '已注销');
    const matrix = loadMatrix(db, NOW);
    const alpit = matrix.find(row => row.identity === 'AlpitJ');
    assert.equal(alpit.followers, 6);
    assert.equal(alpit.gap, '');
    assert.equal(matrix.find(row => row.identity === 'banned').gap.includes('已封禁'), true);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('增量计划使用见过的最新 id，包括已经丢掉的转发', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    addAccount(db, 'AlpitJ', { userId: '959093782745579520', group: '短剧', status: 'ok' });
    const plan = {
      schema: 'x-plan/v1', run_id: 'since-1', source: 'A', lists: ['matrix'], generated_at: NOW.toISOString(), slot: 'since-1', action: 'run',
      accounts: [{ handle: 'AlpitJ', user_id: '959093782745579520', list: 'matrix', group: '短剧' }],
      skipped_accounts: [],
      calls: [
        { seq: 1, call: 'get_users_by_usernames', save_as: '01.json', args: { usernames: ['AlpitJ'] } },
        { seq: 2, call: 'get_users_posts', handle: 'AlpitJ', save_as: '02.json', args: { max_pages: 4 } },
      ],
    };
    const raw = path.join(dir, 'raw', plan.run_id);
    writeJson(path.join(raw, '01.json'), { data: [{ id: '959093782745579520', username: 'AlpitJ', public_metrics: { followers_count: 6, following_count: 1, tweet_count: 2 } }] });
    writeJson(path.join(raw, '02.json'), {
      data: [
        { id: '100', author_id: '959093782745579520', conversation_id: '100', created_at: '2026-11-28T00:00:00.000Z', text: '原创', public_metrics: { impression_count: 5, like_count: 0, retweet_count: 0, reply_count: 0, quote_count: 0, bookmark_count: 0 } },
        { id: '500', author_id: '959093782745579520', conversation_id: '500', created_at: '2026-11-29T00:00:00.000Z', text: '转发', referenced_tweets: [{ type: 'retweeted', id: '9' }], public_metrics: { impression_count: 0, retweet_count: 10, like_count: 0, reply_count: 0, quote_count: 0, bookmark_count: 0 } },
      ],
    });
    ingestRun({ db, dataDir: dir, plan, rawDir: raw });
    assert.equal(db.prepare(`SELECT newest_id FROM watchlist WHERE handle='AlpitJ'`).get().newest_id, '500');
    const next = buildPlan({ db, now: new Date('2026-11-30T13:30:00.000Z'), list: 'matrix', dayLeft: 900, force: true });
    const postsCall = next.calls.find(call => call.call === 'get_users_posts' && call.handle === 'AlpitJ');
    assert.equal(postsCall.args.since_id, '500');
    assert.equal(postsCall.args.exclude.join(','), 'retweets');
    assert.equal(postsCall.args.max_pages, 4);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('翻满 4 页仍有下一页时记为未取全', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    addAccount(db, 'AlpitJ', { userId: '1', status: 'ok' });
    const plan = {
      schema: 'x-plan/v1', run_id: 'pages', source: 'A', lists: ['matrix'], generated_at: NOW.toISOString(), slot: 'pages', action: 'run',
      accounts: [{ handle: 'AlpitJ', user_id: '1', list: 'matrix' }], skipped_accounts: [],
      calls: [
        { seq: 1, call: 'get_users_by_usernames', save_as: '01.json', args: { usernames: ['AlpitJ'] } },
        { seq: 2, call: 'get_users_posts', handle: 'AlpitJ', save_as: '02.json', args: { max_pages: 4 } },
      ],
    };
    const raw = path.join(dir, 'raw', plan.run_id);
    writeJson(path.join(raw, '01.json'), { data: [{ id: '1', username: 'AlpitJ', public_metrics: { followers_count: 3, following_count: 1, tweet_count: 1 } }] });
    for (let page = 1; page <= 4; page += 1) {
      const name = page === 1 ? '02.json' : `02-${page}.json`;
      writeJson(path.join(raw, name), {
        data: [{ id: String(page), author_id: '1', conversation_id: String(page), created_at: '2026-11-28T00:00:00.000Z', text: 'p', public_metrics: { impression_count: 1, like_count: 0, retweet_count: 0, reply_count: 0, quote_count: 0, bookmark_count: 0 } }],
        meta: { next_token: page === 4 ? 'more' : `p${page}` },
      });
    }
    ingestRun({ db, dataDir: dir, plan, rawDir: raw });
    assert.equal(db.prepare(`SELECT backfill_until_id FROM watchlist WHERE handle='AlpitJ'`).get().backfill_until_id, '1');
    assert.equal(loadMatrix(db, NOW).find(row => row.identity === 'AlpitJ').gap, '本次未取全');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('页面脚本能被浏览器解析', () => {
  const names = ['mt.js', 'metrics.js', 'editorial.js', 'app.js'];
  const sources = names.map(name => fs.readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8'));
  for (const src of sources) new Function(src);
  // 合并校验：确保多个非模块 <script> 共享全局作用域时没有顶层 const/let 重名冲突
  new Function(sources.join('\n;\n'));
});

test('夹具入库后矩阵页能读到七个号', () => {
  const dir = tempDir();
  try {
    const loaded = loadDemo(dir, NOW);
    assert.equal(loaded.result.postsKept > 0, true);
    const db = openDatabase(path.join(dir, 'monitor.db'));
    try {
      const matrix = loadMatrix(db, NOW);
      assert.equal(matrix.length, 7);
      const alpit = matrix.find(row => row.identity === 'AlpitJ');
      assert.equal(alpit.followers, 6);
      assert.equal(alpit.posts7 > 0, true);
      assert.equal(alpit.impressions7 >= 172, true);
      assert.equal(alpit.source, 'A');
      assert.equal(alpit.growth7, 2);
      const file = writePlan(dir, buildPlan({ db, now: NOW, list: 'matrix', force: true }));
      assert.equal(fs.existsSync(file), true);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'feeds', `${loaded.plan.run_id}.json`), 'utf8')).schema, 'x-feed/v1');
    } finally { db.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
