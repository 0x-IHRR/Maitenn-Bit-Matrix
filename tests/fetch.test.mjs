import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { filterTweets, mapPostsResult, mapTweetItem, mapUserResult, parseCliJson } from '../adapters/b-twitter-cli.mjs';
import { openDatabase } from '../lib/db.mjs';
import { fetchPlan, READONLY_SUBCOMMANDS } from '../lib/fetch.mjs';
import { ingestRun } from '../lib/ingest.mjs';
import { buildPlan, writePlan } from '../lib/plan.mjs';
import { loadMatrix } from '../lib/matrix-query.mjs';

test('b-twitter-cli 能准确映射正常用户、查无此号、封禁与推文指标', () => {
  assert.deepEqual([...READONLY_SUBCOMMANDS].sort(), ['search', 'tweet', 'user', 'user-posts']);
  assert.deepEqual(parseCliJson('🔐 Getting cookies...\n{"ok":true,"data":{"id":"1"}}'), { ok: true, data: { id: '1' } });

  const ok = mapUserResult('AlpitJ', { ok: true, data: { id: '959', screenName: 'AlpitJ', name: '同频短剧', followers: 7, following: 5, tweets: 26 } });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.user.public_metrics.followers_count, 7);

  const missing = mapUserResult('ghost', { ok: false, error: { code: 'not_found', message: 'User @ghost not found' } });
  assert.equal(missing.status, 'not_found');
  assert.equal(missing.error.title, 'Not Found Error');

  const suspended = mapUserResult('ban1', { ok: false, error: { code: 'suspended', message: 'User has been suspended: [12345]' } });
  assert.equal(suspended.status, 'suspended');
  assert.match(suspended.error.detail, /suspended/i);

  const original = mapTweetItem({
    id: '200',
    text: 'EP7',
    author: { id: '959', screenName: 'AlpitJ' },
    metrics: { views: 48, likes: 2, retweets: 1, replies: 0, quotes: 0, bookmarks: 3 },
    createdAtISO: '2026-12-02T23:45:00+00:00',
    isRetweet: false,
  });
  assert.equal(original.public_metrics.impression_count, 48);
  assert.equal(original.referenced_tweets, undefined);

  const retweet = mapTweetItem({ id: '201', text: 'RT', author: { id: '959' }, metrics: { views: 999 }, isRetweet: true });
  assert.deepEqual(retweet.referenced_tweets, [{ type: 'retweeted', id: '201' }]);

  const quote = mapTweetItem({ id: '202', text: 'Q', author: { id: '959' }, metrics: { views: 10 }, isRetweet: false, quotedTweet: { id: '100' } });
  assert.deepEqual(quote.referenced_tweets, [{ type: 'quoted', id: '100' }]);

  const filtered = filterTweets([
    { id: '100', created_at: '2026-11-20T00:00:00Z' },
    { id: '150', created_at: '2026-12-01T00:00:00Z' },
    { id: '200', created_at: '2026-12-02T00:00:00Z' },
  ], { sinceId: '150' });
  assert.deepEqual(filtered.map(t => t.id), ['200']);

  const byTime = mapPostsResult({
    ok: true,
    data: [
      { id: '10', text: 'old', author: { id: '1' }, metrics: { views: 1 }, createdAtISO: '2026-11-01T00:00:00Z', isRetweet: false },
      { id: '20', text: 'new', author: { id: '1' }, metrics: { views: 5 }, createdAtISO: '2026-12-02T00:00:00Z', isRetweet: false },
    ],
  }, { startTime: '2026-11-25T00:00:00Z' });
  assert.deepEqual(byTime.data.map(t => t.id), ['20']);
});

test('plan -> fetchPlan -> ingestRun 离线全链路闭环正常入库并过滤纯转发', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-fetch-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-03T12:00:00.000Z');
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('AlpitJ', 'matrix', '短剧', '同频短剧', 1, 'pending', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('MissingGuy', 'matrix', '真人', '', 1, 'pending', ?, 'test')`).run(now.toISOString());

    const plan = buildPlan({ db, now, list: 'matrix', force: true });
    writePlan(dir, plan);

    const invoked = [];
    const runner = async (_bin, args) => {
      invoked.push(args);
      if (args[0] === 'user' && args[1] === 'AlpitJ') {
        return { code: 0, stdout: JSON.stringify({ ok: true, data: { id: '959', screenName: 'AlpitJ', name: '同频短剧', followers: 12, following: 5, tweets: 26 } }), stderr: '' };
      }
      if (args[0] === 'user' && args[1] === 'MissingGuy') {
        return { code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'not_found', message: 'User @MissingGuy not found' } }), stderr: '' };
      }
      if (args[0] === 'user-posts' && args[1] === 'AlpitJ') {
        return {
          code: 0,
          stdout: JSON.stringify({
            ok: true,
            data: [
              { id: '2128274262381498794', text: '原创剧集', author: { id: '959', screenName: 'AlpitJ' }, metrics: { views: 480, likes: 12, retweets: 2, replies: 1, quotes: 0, bookmarks: 5 }, createdAtISO: '2026-12-02T23:45:00+00:00', isRetweet: false },
              { id: '2128274262381498795', text: 'RT 别人的', author: { id: '959', screenName: 'AlpitJ' }, metrics: { views: 99999, likes: 100 }, createdAtISO: '2026-12-02T20:00:00+00:00', isRetweet: true },
            ],
          }),
          stderr: '',
        };
      }
      throw new Error(`unexpected call: ${args.join(' ')}`);
    };

    const fetched = await fetchPlan({ dataDir: dir, plan, intervalMs: 0, runner, sleep: async () => {} });
    assert.equal(fetched.skipped, false);
    // MissingGuy 在查用户时已确认不存在，不再浪费一次 user-posts 调用
    assert.equal(invoked.some(args => args[0] === 'user-posts' && args[1] === 'MissingGuy'), false);

    // 验证同轮已拉过的帖子在 get_posts_by_ids 中直接复用，不再调 twitter tweet
    const refreshPlan = {
      ...plan,
      run_id: `${plan.run_id}-reuse`,
      calls: [
        ...plan.calls,
        { seq: 99, call: 'get_posts_by_ids', save_as: '99.json', args: { ids: ['2128274262381498794'] } },
      ],
    };
    const reused = await fetchPlan({ dataDir: dir, plan: refreshPlan, intervalMs: 0, runner, sleep: async () => {} });
    assert.equal(reused.skipped, false);
    assert.equal(invoked.some(args => args[0] === 'tweet'), false);

    const ingested = ingestRun({ db, dataDir: dir, runId: plan.run_id, plan });
    assert.equal(ingested.postsKept, 1);
    assert.equal(ingested.dropped.retweet, 1);

    const matrix = loadMatrix(db, now);
    const alpit = matrix.find(row => row.identity === 'AlpitJ');
    const ghost = matrix.find(row => row.identity === 'MissingGuy');
    assert.equal(alpit.followers, 12);
    assert.equal(alpit.posts7, 1);
    assert.equal(alpit.impressions7, 480);
    assert.equal(ghost.gap, '查无此号');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
