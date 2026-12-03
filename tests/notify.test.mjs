import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { writeBriefing } from '../lib/insights.mjs';
import { collectAlerts, dispatchAlerts, formatDailyDigest, readTelegramConfig, writeTelegramConfig } from '../lib/notify.mjs';

test('Telegram 配置读写权限 600 且仅在配置齐全时启用', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-tgcfg-'));
  try {
    assert.equal(readTelegramConfig(dir).enabled, false);
    const file = writeTelegramConfig(dir, { botToken: '123:abc', chatId: '999888' });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const loaded = readTelegramConfig(dir);
    assert.equal(loaded.enabled, true);
    assert.equal(loaded.botToken, '123:abc');
    assert.equal(loaded.chatId, '999888');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('新评论、爆款起飞、异常告警严格增量推送且不重复轰炸', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-tg-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-03T12:00:00Z');
  try {
    writeTelegramConfig(dir, { botToken: '123:abc', chatId: '42' });
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('main1', 'matrix', '短剧', '越界短剧', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('main1', 'r1', 'A', ?, 1000, 'ok')`).run(now.toISOString());
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('p1', 'main1', 'original', ?, '短剧第一集', 'https://x.com/main1/status/p1', ?, ?)`).run(now.toISOString(), now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES ('p1', 'r1', 'A', ?, 2000, 10, 1, 1, 0, 15)`).run(now.toISOString());

    // 首次仅建立通知基线，不把旧数据当新提醒刷屏
    const first = collectAlerts(db, dir, { now, persist: true });
    assert.equal(first.initialized, false);
    assert.equal(first.alerts.length, 0);

    // 模拟下一次抓取：评论从 1 -> 4，浏览从 2000 -> 15000，账号被封禁
    const t2 = new Date('2026-12-03T13:00:00Z');
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES ('p1', 'r2', 'A', ?, 15000, 80, 10, 4, 0, 120)`).run(t2.toISOString());
    db.prepare(`UPDATE watchlist SET status='suspended', status_detail='已封禁' WHERE handle='main1'`).run();

    const sentPayloads = [];
    const mockFetch = async (url, init) => {
      sentPayloads.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    const second = await dispatchAlerts({ db, dataDir: dir, now: t2, fetchImpl: mockFetch });
    assert.equal(second.sent, 3);
    assert.equal(sentPayloads.length, 1);
    const msg = sentPayloads[0].body.text;
    assert.match(msg, /新评论 \+3/);
    assert.match(msg, /破万起量/);
    assert.match(msg, /账号提醒/);

    // 再次运行无新增变化，绝不重复推送
    const third = await dispatchAlerts({ db, dataDir: dir, now: t2, fetchImpl: mockFetch });
    assert.equal(third.sent, 0);
    assert.equal(sentPayloads.length, 1);

    // 每日简报包含收藏率和运营建议
    writeBriefing(dir, { date: '2026-12-04', headline: '加发晚间短剧', do_more: ['加精准标签'], do_less: ['正文外链'] });
    const digest = formatDailyDigest(db, dir, t2);
    assert.match(digest, /整体收藏率/);
    assert.match(digest, /加发晚间短剧/);

    // 200000 刚好不算 20 万爆款；发送失败不落盘状态，下次可补发
    const t3 = new Date('2026-12-03T14:00:00Z');
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES ('p1', 'r3', 'A', ?, 200000, 100, 10, 6, 0, 150)`).run(t3.toISOString());
    const failFetch = async () => ({ ok: false, status: 500, json: async () => ({ ok: false, description: 'boom' }) });
    await assert.rejects(() => dispatchAlerts({ db, dataDir: dir, now: t3, fetchImpl: failFetch }), /500/);
    // 失败后重试仍能补发（且只有新评论 +2，不含 200000 误报）
    const retry = await dispatchAlerts({ db, dataDir: dir, now: t3, fetchImpl: mockFetch });
    assert.equal(retry.sent, 1);
    assert.match(sentPayloads.at(-1).body.text, /新评论 \+2/);
    assert.doesNotMatch(sentPayloads.at(-1).body.text, /20万爆款/);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
