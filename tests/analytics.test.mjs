import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bookmarkPermille, buildHourlyHeatmap, buildTimeSlots, deepEngagementShare, detectAnomalies, detectLang, postSignals, readBriefing, rollingBaseline, writeBriefing } from '../lib/insights.mjs';
import { openDatabase } from '../lib/db.mjs';
import { checkSearchVisibility } from '../lib/fetch.mjs';

test('发帖时段统计正确区分工作日与周末并找出最佳时段', () => {
  const posts = [
    // 周二 20:00 (18-22 晚间)
    { createdAt: '2026-12-01T12:00:00Z', impressions: 5000, engagementRate: 2.0 },
    { createdAt: '2026-12-02T12:30:00Z', impressions: 7000, engagementRate: 3.0 },
    // 周二 10:00 (09-12 上午)
    { createdAt: '2026-12-01T02:00:00Z', impressions: 400, engagementRate: 1.0 },
    // 周六 15:00 (12-18 下午)
    { createdAt: '2026-11-28T07:00:00Z', impressions: 12000, engagementRate: 4.0 },
    { createdAt: '2026-11-29T07:30:00Z', impressions: 10000, engagementRate: 3.5 },
  ];
  const slots = buildTimeSlots(posts);
  assert.equal(slots.weekday.find(s => s.key === '18-22').medianViews, 6000);
  assert.equal(slots.weekend.find(s => s.key === '12-18').medianViews, 11000);
  assert.equal(slots.bestSlot.dayType, '周末');
  assert.equal(slots.bestSlot.key, '12-18');
});

test('深互动占比、滚动中位基线与帖子信号计算准确', () => {
  assert.equal(deepEngagementShare({ likes: 60, reposts: 10, replies: 10, quotes: 0, bookmarks: 20 }), 40);
  assert.equal(deepEngagementShare({ likes: 0, reposts: 0 }), null);

  assert.deepEqual(postSignals('好剧推荐 #短剧 https://t.co/abc'), { hasHashtag: true, hasExternalLink: false });
  assert.deepEqual(postSignals('看这里 https://example.com/a'), { hasHashtag: false, hasExternalLink: true });

  const base = rollingBaseline([
    { postId: '1', createdAt: '2026-12-01T00:00:00Z', impressions: 100 },
    { postId: '2', createdAt: '2026-12-02T00:00:00Z', impressions: 300 },
    { postId: '3', createdAt: '2026-12-03T00:00:00Z', impressions: 500 },
  ], 10);
  assert.equal(base[0].baseline, null);
  assert.equal(base[1].baseline, 200);
  assert.equal(base[2].baseline, 300);

  assert.equal(bookmarkPermille(10000, 160), 16);
  assert.equal(bookmarkPermille(0, 10), null);
  assert.equal(detectLang('越界短剧 EP1'), 'zh');
  assert.equal(detectLang('Bears outdoor video #gay'), 'en');

  const heat = buildHourlyHeatmap([
    { createdAt: '2026-12-01T14:15:00Z', impressions: 50000, engagementRate: 3 }, // 周二上海 22:15
    { createdAt: '2026-12-02T14:40:00Z', impressions: 60000, engagementRate: 4 }, // 周三上海 22:40
    { createdAt: '2026-11-28T06:10:00Z', impressions: 8000, engagementRate: 2 },  // 周六上海 14:10
  ]);
  assert.equal(heat.weekday.length, 24);
  assert.equal(heat.weekend.length, 24);
  assert.equal(heat.weekday[22].medianViews, 55000);
  assert.equal(heat.bestHour.dayType, '工作日');
  assert.equal(heat.bestHour.hour, 22);
});

test('异常检测能识别搜索不可见、疑似限流与突击连发', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const posts = [
    { createdAt: '2026-12-03T10:00:00Z', impressions: 40 },
    { createdAt: '2026-12-03T09:00:00Z', impressions: 60 },
    { createdAt: '2026-12-03T08:00:00Z', impressions: 50 },
    { createdAt: '2026-12-03T07:00:00Z', impressions: 5000 },
    { createdAt: '2026-12-03T06:00:00Z', impressions: 6000 },
    { createdAt: '2026-12-03T05:00:00Z', impressions: 8000 },
    { createdAt: '2026-11-25T05:00:00Z', impressions: 7000 },
  ];
  const tags = detectAnomalies({ search_visible: 0, search_checked_at: '2026-12-03T11:30:00Z' }, posts, now);
  const codes = tags.map(t => t.code);
  assert.equal(codes.includes('search_hidden'), true);
  assert.equal(codes.includes('suspected_throttle'), true);
  assert.equal(codes.includes('cadence_burst'), true);
  const throttle = tags.find(t => t.code === 'suspected_throttle');
  assert.equal(Array.isArray(throttle.reasons) && throttle.reasons.length >= 2, true);
  assert.equal(throttle.reasons[0].includes('40 / 60 / 50'), true);
  const hidden = tags.find(t => t.code === 'search_hidden');
  assert.equal(hidden.reasons.some(r => r.includes('2026-12-03')), true);
  const burst = tags.find(t => t.code === 'cadence_burst');
  assert.equal(burst.reasons.some(r => r.includes('6 条')), true);

  // 先正常多发、后休更 4 天，不应误报突击连发
  const reversePosts = Array.from({ length: 6 }, (_, i) => ({
    createdAt: `2026-11-28T0${i}:00:00Z`,
    impressions: 1000,
  }));
  const reverseTags = detectAnomalies({ search_visible: 1 }, reversePosts, now);
  assert.equal(reverseTags.some(t => t.code === 'cadence_burst'), false);

  // 跌破百播 + 低权外链（非养号、粉丝 < 2000、近 7 天 3 帖均播 < 100 且正文带外链）
  const lowPosts = [
    { createdAt: '2026-12-03T06:00:00Z', impressions: 40, text: '看资源 https://example.com/1' },
    { createdAt: '2026-12-02T06:00:00Z', impressions: 50, text: '第二条内容' },
    { createdAt: '2026-12-01T06:00:00Z', impressions: 60, text: '第三条内容' },
  ];
  const lowTags = detectAnomalies({ search_visible: 1, followers: 300, status: 'ok' }, lowPosts, now);
  assert.equal(lowTags.some(t => t.code === 'below_100_floor'), true);
  assert.equal(lowTags.some(t => t.code === 'early_external_link'), true);

  // 养号中不误报跌破百播；>= 2000 粉不误报低权外链
  const warmTags = detectAnomalies({ search_visible: 1, followers: 30, status: 'warming' }, lowPosts, now);
  assert.equal(warmTags.some(t => t.code === 'below_100_floor'), false);
  const matureTags = detectAnomalies({ search_visible: 1, followers: 3500, status: 'ok' }, lowPosts, now);
  assert.equal(matureTags.some(t => t.code === 'early_external_link'), false);
});

test('briefing.json 读写与 checkSearchVisibility 离线闭环', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-anl-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    assert.equal(readBriefing(dir), null);
    writeBriefing(dir, {
      date: '2026-12-04',
      headline: '短剧号晚间起量明显',
      do_more: ['18-22点加发续集'],
      do_less: ['避免正文带外链'],
      watch: ['越界短剧'],
    });
    const loaded = readBriefing(dir);
    assert.equal(loaded.headline, '短剧号晚间起量明显');
    assert.deepEqual(loaded.doMore, ['18-22点加发续集']);

    db.prepare(`INSERT INTO watchlist (handle, list, enabled, status) VALUES ('ok_acc', 'matrix', 1, 'ok')`).run();
    db.prepare(`INSERT INTO watchlist (handle, list, enabled, status) VALUES ('hid_acc', 'matrix', 1, 'ok')`).run();
    const runner = async (_bin, args) => {
      if (args.includes('ok_acc')) return { code: 0, stdout: JSON.stringify({ ok: true, data: [{ id: '1' }] }), stderr: '' };
      return { code: 0, stdout: JSON.stringify({ ok: true, data: [] }), stderr: '' };
    };
    const res = await checkSearchVisibility({ db, handles: ['ok_acc', 'hid_acc'], intervalMs: 0, runner, sleep: async () => {} });
    assert.equal(res.calls, 2);
    assert.equal(db.prepare(`SELECT search_visible FROM watchlist WHERE handle='ok_acc'`).get().search_visible, 1);
    assert.equal(db.prepare(`SELECT search_visible FROM watchlist WHERE handle='hid_acc'`).get().search_visible, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
