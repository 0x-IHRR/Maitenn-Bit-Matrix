import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeTweet } from '../adapters/a-xtools.mjs';
import { classifyAll } from '../lib/clean.mjs';

const SELF = '100';
const OTHER = '200';
const COMMENTER = '300';

function tweet(raw) {
  return normalizeTweet({
    id: raw.id,
    author_id: raw.user || SELF,
    conversation_id: raw.conversation ?? raw.id,
    in_reply_to_user_id: raw.replyTo ?? null,
    created_at: '2026-11-28T00:00:00.000Z',
    text: raw.text || '正文',
    referenced_tweets: raw.refs || [],
    public_metrics: raw.metrics || { impression_count: 10, like_count: 1, retweet_count: 0, reply_count: 0, quote_count: 0, bookmark_count: 0 },
  }, '2026-11-30T01:30:00.000Z');
}

function run(tweets, extra = []) {
  return classifyAll(tweets, { userId: SELF, extraPosts: extra });
}

test('原创和引用都保留', () => {
  const result = run([
    tweet({ id: '1' }),
    tweet({ id: '2', refs: [{ type: 'quoted', id: '9' }] }),
  ]);
  assert.deepEqual(result.kept.map(item => item.kind), ['original', 'quote']);
  assert.equal(result.dropped.retweet, 0);
  assert.equal(result.pending.length, 0);
});

test('纯转发丢掉，不把原帖的转发数当成自己的', () => {
  const result = run([
    tweet({
      id: '3',
      refs: [{ type: 'retweeted', id: '8' }],
      metrics: { impression_count: 0, like_count: 0, retweet_count: 233, reply_count: 0, quote_count: 0, bookmark_count: 0 },
    }),
  ]);
  assert.equal(result.kept.length, 0);
  assert.equal(result.dropped.retweet, 1);
});

test('回复别人的帖记入 reply_to_others', () => {
  const result = run([
    tweet({ id: '11', conversation: '10', replyTo: OTHER, refs: [{ type: 'replied_to', id: '10' }] }),
  ], [tweet({ id: '10', user: OTHER, conversation: '10' })]);
  assert.equal(result.kept.length, 0);
  assert.equal(result.dropped.reply_to_others, 1);
});

test('接着自己帖子往下写的串保留为 self_reply', () => {
  const result = run([
    tweet({ id: '20' }),
    tweet({ id: '21', conversation: '20', replyTo: SELF, refs: [{ type: 'replied_to', id: '20' }] }),
    tweet({ id: '22', conversation: '20', replyTo: SELF, refs: [{ type: 'replied_to', id: '21' }] }),
  ]);
  assert.deepEqual(result.kept.map(item => [item.post_id, item.kind]), [
    ['20', 'original'],
    ['21', 'self_reply'],
    ['22', 'self_reply'],
  ]);
});

test('号主回复评论者记入 reply_to_commenters，不算发帖', () => {
  const result = run([
    tweet({ id: '30' }),
    tweet({ id: '31', conversation: '30', replyTo: COMMENTER, refs: [{ type: 'replied_to', id: '39' }] }),
  ]);
  assert.equal(result.kept.map(item => item.post_id).join(','), '30');
  assert.equal(result.dropped.reply_to_commenters, 1);
  assert.equal(result.dropped.reply_to_others, 0);
});

test('自己帖下嵌套回复评论者同样不算', () => {
  const result = run([
    tweet({ id: '40' }),
    tweet({ id: '42', conversation: '40', replyTo: COMMENTER, refs: [{ type: 'replied_to', id: '41' }] }),
  ], [tweet({ id: '41', user: COMMENTER, conversation: '40', replyTo: SELF, refs: [{ type: 'replied_to', id: '40' }] })]);
  assert.equal(result.dropped.reply_to_commenters, 1);
  assert.equal(result.kept.some(item => item.post_id === '42'), false);
});

test('在别人帖下回复自己记入 reply_to_others', () => {
  const result = run([
    tweet({ id: '52', conversation: '50', replyTo: SELF, refs: [{ type: 'replied_to', id: '51' }] }),
  ], [tweet({ id: '50', user: OTHER, conversation: '50' })]);
  assert.equal(result.kept.length, 0);
  assert.equal(result.dropped.reply_to_others, 1);
});

test('一页里回复别人的 18 条全部丢掉，原创留下', () => {
  const tweets = [];
  for (let index = 0; index < 7; index += 1) tweets.push(tweet({ id: String(1000 + index) }));
  for (let index = 0; index < 18; index += 1) {
    tweets.push(tweet({
      id: String(2000 + index),
      conversation: String(8000 + index),
      replyTo: OTHER,
      refs: [{ type: 'replied_to', id: String(7000 + index) }],
    }));
  }
  const result = run(tweets);
  assert.equal(result.kept.length, 7);
  assert.equal(result.kept.every(item => item.kind === 'original'), true);
  assert.equal(result.dropped.reply_to_others, 18);
  assert.equal(result.dropped.reply_to_commenters, 0);
  assert.equal(result.kept.some(item => item.kind === 'self_reply'), false);
});
