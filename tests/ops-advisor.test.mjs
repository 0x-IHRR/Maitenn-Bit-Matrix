import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { createHandler } from '../server.mjs';
import {
  addExperiment,
  applyRescueDecision,
  batchCheckin,
  buildOpsWorkbench,
  deleteExperiment,
  renderPlaybookMarkdown,
  toggleCheckin,
  updateAccountOpsMeta,
  updateExperimentVerdict,
} from '../lib/ops-advisor.mjs';
import { deleteSopTemplate, readSopTemplates, resetSopTemplates, upsertSopTemplate } from '../lib/sop-store.mjs';
import { createObserverLoginController, extractXCookies } from '../lib/observer-auth.mjs';
import { writeAiConfig } from '../lib/ai-briefing.mjs';

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-ops-adv-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  return {
    dir,
    db,
    cleanup() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function seedAccount(db, { handle, list = 'matrix', group = '短剧', displayName = '', status = 'ok', searchVisible = 1, followers = 500, addedAt = '2026-11-01', sopId = '', accountRole = '', isBlueV = 0 } = {}) {
  db.prepare(`
    INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, search_visible, added_at, sop_id, account_role, is_blue_v, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
  `).run(handle, list, group, displayName || handle, status, searchVisible, addedAt, sopId, accountRole, isBlueV, '2026-12-05T00:00:00Z');
  db.prepare(`
    INSERT INTO account_snapshots (handle, fetched_at, followers, following, tweet_count, status)
    VALUES (?, ?, ?, 50, 20, ?)
  `).run(handle, '2026-12-05T01:00:00Z', followers, status);
}

function seedPost(db, { postId, handle, createdAt, text, impressions = 500, likes = 10, reposts = 2, replies = 1, quotes = 0, bookmarks = 2 } = {}) {
  db.prepare(`
    INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched)
    VALUES (?, ?, 'original', ?, ?, ?, ?, ?)
  `).run(postId, handle, createdAt, text, `https://x.com/${handle}/status/${postId}`, createdAt, createdAt);
  db.prepare(`
    INSERT INTO post_snapshots (post_id, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(postId, createdAt, impressions, likes, reposts, replies, quotes, bookmarks);
}

test('SOP 模板内置 3 套并支持自定义增改删与重置', () => {
  const { dir, cleanup } = makeEnv();
  try {
    const initial = readSopTemplates(dir);
    assert.equal(initial.length, 3);
    assert.deepEqual(initial.map(t => t.id), ['fast_5d', 'steady_30d', 'aggressive_test']);

    const created = upsertSopTemplate(dir, {
      name: '实验A-短剧日2更',
      warmingDays: 7,
      quotas: { warming: 0, growing: 2, scaling: 3, recovering: 1 },
      variableNote: '仅改日更频次为 2 条做对照',
    });
    assert.equal(created.templates.length, 4);
    assert.equal(created.template.builtin, false);

    assert.throws(() => deleteSopTemplate(dir, 'fast_5d'), /不可删除/);
    const afterDel = deleteSopTemplate(dir, created.template.id);
    assert.equal(afterDel.templates.length, 3);

    const reset = resetSopTemplates(dir);
    assert.equal(reset.templates.length, 3);
  } finally {
    cleanup();
  }
});

test('核心规则引擎：4态阶段、合约健康度、资产ROI、高藏低播、分权重排期与团队号零污染', () => {
  const { dir, db, cleanup } = makeEnv();
  const now = new Date('2026-12-05T06:00:00Z'); // 上海 14:00
  try {
    // 1. 养号期新号（D3，不应排常规高密发帖，进入养号打卡池）
    seedAccount(db, { handle: 'warm_acc', displayName: '养号新兵', status: 'warming', followers: 30, addedAt: '2026-12-03' });

    // 2. 高权重主力号（>=3000粉 + 高播 + 蓝V + 1条24h爆帖）
    seedAccount(db, { handle: 'hero_acc', displayName: '主力大号', followers: 4800, addedAt: '2026-09-01', sopId: 'steady_30d', accountRole: 'official', isBlueV: 1 });
    for (let i = 0; i < 6; i += 1) {
      const day = 1 + i;
      seedPost(db, {
        postId: `hero_${i}`,
        handle: 'hero_acc',
        createdAt: `2026-12-0${day}T03:00:00Z`,
        text: `第 ${i + 1} 集强冲突预告 #古风短剧推荐 #反转剧情名场面`,
        impressions: i === 4 ? 26000 : 3200,
        likes: 80,
        reposts: 18,
        replies: 12,
        bookmarks: 45,
      });
    }

    // 3. 高资产红牌号（搜索不可见 -> 应建议补保证金救仓）
    seedAccount(db, { handle: 'rescue_acc', displayName: '受限大号', followers: 3500, searchVisible: 0, addedAt: '2026-08-01' });
    seedPost(db, {
      postId: 'res_1',
      handle: 'rescue_acc',
      createdAt: '2026-12-04T02:00:00Z',
      text: '完整资源看这里 https://example.com/landing #吃瓜 #今日吃瓜 #实时吃瓜 #吃瓜群众',
      impressions: 200,
    });

    // 4. 低资产跌破 100 底线号（近 7 天 3 帖均播 < 100 且低粉 + 间隔 < 60m + 正文挂外链 -> 应建议考虑止损换号）
    seedAccount(db, { handle: 'low_acc', displayName: '低迷小号', followers: 120, addedAt: '2026-10-01' });
    seedPost(db, { postId: 'low_1', handle: 'low_acc', createdAt: '2026-12-03T04:00:00Z', text: '看链接 https://bad.example.com/a', impressions: 40 });
    seedPost(db, { postId: 'low_2', handle: 'low_acc', createdAt: '2026-12-03T04:25:00Z', text: '再来一条 #吃瓜 #大瓜 #每日吃瓜', impressions: 55 });
    seedPost(db, { postId: 'low_3', handle: 'low_acc', createdAt: '2026-12-04T04:00:00Z', text: '第三条内容', impressions: 60 });

    // 5. 高藏低播号（内容有货、钩子偏弱）
    seedAccount(db, { handle: 'hook_acc', displayName: '干货潜质号', followers: 900, addedAt: '2026-10-15' });
    for (let i = 0; i < 4; i += 1) {
      seedPost(db, {
        postId: `hook_${i}`,
        handle: 'hook_acc',
        createdAt: `2026-12-0${i + 1}T05:00:00Z`,
        text: `深度干货拆解第 ${i + 1} 期`,
        impressions: 320,
        likes: 6,
        reposts: 3,
        replies: 2,
        bookmarks: 9, // 藏‰ = 28.1‰ >= 10‰
      });
    }

    // 6. 团队队友账号（绝对不能混进个人作战台！）
    seedAccount(db, { handle: 'teammate_only', list: 'team', displayName: '队友号', followers: 9999 });

    const wb = buildOpsWorkbench(db, dir, { now });

    // 团队号零污染
    assert.equal(wb.opsMap.teammate_only, undefined);
    assert.equal(wb.counts.totalAccounts, 5);

    // 养号新兵：第 3 天，在养号池
    const warm = wb.opsMap.warm_acc;
    assert.equal(warm.stage, 'warming');
    assert.equal(warm.warmingDay, 3);
    assert.equal(wb.warmingQueue.some(w => w.handle === 'warm_acc'), true);

    // 主力大号：scaling + L3 + 绿牌 + 24h 爆帖提醒
    const hero = wb.opsMap.hero_acc;
    assert.equal(hero.stage, 'scaling');
    assert.equal(hero.weight.tier, 'L3');
    assert.equal(hero.health.zone, 'green');
    assert.equal(hero.linkPolicy.allowed, true);
    assert.equal(wb.hotAlerts.some(h => h.postId === 'hero_4'), true);

    // 受限大号：红牌 + 高资产 -> 建议救仓，且识别到 Tag 堆砌
    const rescue = wb.opsMap.rescue_acc;
    assert.equal(rescue.stage, 'recovering');
    assert.equal(rescue.asset.tier, 'high');
    assert.equal(rescue.asset.rescueDecision, 'rescue');
    assert.equal(rescue.health.deductions.some(d => d.code === 'search_hidden'), true);
    assert.equal(rescue.health.deductions.some(d => d.code === 'tag_stuffing'), true);

    // 低迷小号：红牌/恢复期 + 低资产 -> 建议评估止损，且命中低权外链 + 间隔过密
    const low = wb.opsMap.low_acc;
    assert.equal(low.stage, 'recovering');
    assert.equal(low.asset.rescueDecision, 'consider_abandon');
    assert.equal(low.health.deductions.some(d => d.code === 'early_external_link'), true);
    assert.equal(low.health.deductions.some(d => d.code === 'tight_post_gap'), true);

    // 干货潜质号：命中高藏低播反向诊断
    const hook = wb.opsMap.hook_acc;
    assert.equal(hook.contentDiagnosis.code, 'high_bookmark_low_views');

    // 今日打卡闭环
    toggleCheckin(db, { day: wb.today, handle: 'warm_acc', taskType: 'warming', slotKey: 'daily', done: true });
    const wb2 = buildOpsWorkbench(db, dir, { now, autoDetectShifts: false });
    assert.equal(wb2.counts.warmingDone, 1);
  } finally {
    cleanup();
  }
});

test('双线抓拍（人工切SOP + 自动行为突变捕获）、疑似死路回测与 Markdown 避坑手册导出', () => {
  const { dir, db, cleanup } = makeEnv();
  const now = new Date('2026-12-05T06:00:00Z');
  try {
    seedAccount(db, { handle: 'exp_acc', displayName: '实验号', followers: 1800, addedAt: '2026-10-01', searchVisible: 1 });
    // 前 7 天（11/26~12/01）：发 2 帖、无外链
    seedPost(db, { postId: 'p_old_1', handle: 'exp_acc', createdAt: '2026-11-27T04:00:00Z', text: '正常内容 1', impressions: 1200 });
    seedPost(db, { postId: 'p_old_2', handle: 'exp_acc', createdAt: '2026-11-30T04:00:00Z', text: '正常内容 2', impressions: 1400 });
    // 近 3 天（12/03~12/05）：猛发 6 帖且首次挂正文外链 -> 应触发自动捕获（频次突增 + 首次正文挂链）
    for (let i = 0; i < 6; i += 1) {
      const h = String(2 + (i % 3) * 3).padStart(2, '0');
      const d = i < 3 ? '03' : '04';
      seedPost(db, {
        postId: `p_new_${i}`,
        handle: 'exp_acc',
        createdAt: `2026-12-${d}T${h}:00:00Z`,
        text: i === 0 ? '今天突然挂个外链 https://promo.example.com' : `突增测试帖 ${i}`,
        impressions: 900,
      });
    }

    // 1. 触发自动行为突变捕获（7 天内重跑幂等去重）
    const wb1 = buildOpsWorkbench(db, dir, { now });
    const autoExps1 = wb1.experiments.filter(e => e.source === 'auto');
    assert.equal(autoExps1.length >= 2, true);
    const wb1Again = buildOpsWorkbench(db, dir, { now });
    assert.equal(wb1Again.experiments.filter(e => e.source === 'auto').length, autoExps1.length);

    // 2. 人工切换 SOP 自动留痕基线
    const metaRes = updateAccountOpsMeta(db, dir, 'exp_acc', { sopId: 'aggressive_test', accountRole: 'test' }, { now });
    assert.ok(metaRes.autoLoggedExp?.id);

    // 3. 模拟 24 小时后突发搜索不可见 -> 应自动标为「suspected_pitfall（疑似死路）」
    db.prepare(`UPDATE watchlist SET search_visible = 0 WHERE handle = 'exp_acc'`).run();
    const after24h = new Date('2026-12-06T06:00:00Z');
    const wbAfter = buildOpsWorkbench(db, dir, { now: after24h, autoDetectShifts: false });
    const switchExp = wbAfter.experiments.find(e => e.id === metaRes.autoLoggedExp.id);
    assert.equal(switchExp.autoSignal, 'suspected_pitfall');

    // 4. 人工定性为确认踩坑，并新增一条已验证有效因子，验证导出 Markdown
    updateExperimentVerdict(db, switchExp.id, { verdict: 'pitfall', verdictNote: '切激进型并猛发第二天即搜索不可见，死路！' }, { now: after24h });
    const goodExp = addExperiment(db, dir, {
      handle: '_global',
      changeSummary: '小号改用 3~4 个 5 字以上长尾 Tag',
      verdict: 'effective',
      verdictNote: '精准长尾词让 500 粉小号中位浏览翻倍',
    }, { now: after24h });

    const wbFinal = buildOpsWorkbench(db, dir, { now: after24h, autoDetectShifts: false });
    const md = renderPlaybookMarkdown(wbFinal);
    assert.match(md, /血泪避坑录/);
    assert.match(md, /切激进型并猛发第二天即搜索不可见/);
    assert.match(md, /已验证有效正向因子/);
    assert.match(md, /小号改用 3~4 个 5 字以上长尾 Tag/);

    deleteExperiment(db, goodExp.id);
  } finally {
    cleanup();
  }
});

test('HTTP API 端到端闭环：workbench / checkin / account_meta / sop / experiment / export-playbook', async () => {
  const { dir, db, cleanup } = makeEnv();
  const key = 'test-ops-key-1234567890';
  seedAccount(db, { handle: 'api_acc', displayName: '接口测试号', followers: 2600, addedAt: '2026-10-01' });
  seedPost(db, { postId: 'ap1', handle: 'api_acc', createdAt: '2026-12-04T04:00:00Z', text: '测试内容', impressions: 2500 });
  const appRoot = path.resolve(import.meta.dirname, '..');
  const handler = createHandler({ appRoot, dataDir: dir, key, db });
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    // 1. 通过 ?key 换取 Cookie
    const login = await fetch(`${base}/?key=${key}`, { redirect: 'manual' });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.includes('xm_key='));

    const headers = { cookie, origin: base, 'content-type': 'application/json' };
    // 2. 拉取 /api/ops/workbench
    const wbRes = await fetch(`${base}/api/ops/workbench`, { headers: { cookie } });
    assert.equal(wbRes.status, 200);
    const wb = await wbRes.json();
    assert.equal(wb.opsMap.api_acc.stage, 'scaling');

    // 3. 打卡 & 修改单号运营属性（切换 SOP 自动记实验）
    const chkRes = await fetch(`${base}/api/ops`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'checkin', day: wb.today, handle: 'api_acc', taskType: 'post', slotKey: 'post:1', done: true }),
    });
    assert.equal(chkRes.status, 200);

    const metaRes = await fetch(`${base}/api/ops`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'account_meta', handle: 'api_acc', sopId: 'steady_30d', accountRole: 'official', isBlueV: true }),
    });
    assert.equal(metaRes.status, 200);
    const metaJson = await metaRes.json();
    assert.equal(metaJson.sopId, 'steady_30d');
    assert.ok(metaJson.autoLoggedExp?.id);

    // 4. 更新实验定性并导出 Markdown
    const vRes = await fetch(`${base}/api/ops`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'experiment_verdict', id: metaJson.autoLoggedExp.id, verdict: 'effective', verdictNote: '稳健官号表现稳' }),
    });
    assert.equal(vRes.status, 200);

    const expRes = await fetch(`${base}/api/ops/export-playbook`, { headers: { cookie } });
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.match(expJson.markdown, /稳健官号表现稳/);

    // 5. /api/status 返回 opsMap 与 sopTemplates
    const stRes = await fetch(`${base}/api/status`, { headers: { cookie } });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.opsMap.api_acc.sopId, 'steady_30d');
    assert.equal(stJson.opsMap.api_acc.isBlueV, true);
    assert.equal(stJson.sopTemplates.length, 3);

    // 6. 验证 /api/ops rescue_decision 端到端闭环
    const decRes = await fetch(`${base}/api/ops`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'rescue_decision', day: wb.today, handles: ['api_acc'], decision: 'abandon' }),
    });
    assert.equal(decRes.status, 200);
    const wbAfterDec = await (await fetch(`${base}/api/ops/workbench`, { headers: { cookie } })).json();
    assert.equal(wbAfterDec.todaySlots.some(s => s.handle === 'api_acc'), false);

    // 7. 验证 /static/ops.js 已注册在 STATIC_FILES 白名单且返回 200
    const jsRes = await fetch(`${base}/static/ops.js`, { headers: { cookie } });
    assert.equal(jsRes.status, 200);
    const jsText = await jsRes.text();
    assert.match(jsText, /window\.OpsUI/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    cleanup();
  }
});

test('方案 B 回归：同类救火分组合并、换号决策移除当日发帖、15:55 逾期与下一条判定', () => {
  const { dir, db, cleanup } = makeEnv();
  // 上海时间 15:55
  const now = new Date('2026-12-05T07:55:00Z');
  try {
    // 两个粉丝数不同的低资产搜索不可见账号（3 粉与 7 粉）-> 必须合并进同一个 rescueGroup
    seedAccount(db, { handle: 'low_a', displayName: '同频短剧', followers: 3, searchVisible: 0, addedAt: '2026-10-01' });
    seedAccount(db, { handle: 'low_b', displayName: '熊叔阿野', followers: 7, searchVisible: 0, addedAt: '2026-10-01' });
    // 一个中资产搜索不可见账号 -> 单独归为救仓组
    seedAccount(db, { handle: 'mid_a', displayName: '松开的领带', followers: 800, searchVisible: 0, addedAt: '2026-09-01' });
    // 两个主力健康号，确保产生多个时间段发帖槽位
    seedAccount(db, { handle: 'main_a', displayName: '越界短剧', followers: 4200, addedAt: '2026-08-01' });
    for (let i = 0; i < 5; i += 1) {
      seedPost(db, { postId: `ma_${i}`, handle: 'main_a', createdAt: `2026-12-0${i + 1}T01:00:00Z`, text: '主力内容', impressions: 2600 });
    }

    const wb1 = buildOpsWorkbench(db, dir, { now, autoDetectShifts: false });
    assert.equal(wb1.nowTimeSh, '15:55');

    // 1. 分组合并：3 粉和 7 粉的低资产止损账号必须合成 1 组
    const abandonGroup = wb1.rescueGroups.find(g => g.decision === 'consider_abandon' && g.assetTier === 'low');
    assert.ok(abandonGroup, '应存在低资产止损分组');
    assert.equal(abandonGroup.items.length, 2);
    assert.equal(abandonGroup.followersRange, '3～7 粉');
    assert.equal(wb1.rescueGroups.length, 2); // 1 组低资产止损 + 1 组中资产救仓

    // 决策前 low_a 与 low_b 都有当日发帖槽位，且带有 pendingDecision
    assert.equal(wb1.todaySlots.some(s => s.handle === 'low_a'), true);
    assert.equal(wb1.todaySlots.some(s => s.handle === 'low_b'), true);
    const lowSlot = wb1.todaySlots.find(s => s.handle === 'low_a');
    assert.equal(lowSlot.opsMeta.pendingDecision, 'consider_abandon');

    // 2. 逾期与下一条判定（基于 15:55）
    for (const s of wb1.todaySlots) {
      if (s.recommendedTime < '15:55') assert.equal(s.isOverdue, true, `${s.recommendedTime} 应判定为已过点`);
      else assert.equal(s.isOverdue, false, `${s.recommendedTime} 不应判定为已过点`);
    }
    const firstFuture = wb1.todaySlots.find(s => !s.isOverdue);
    if (firstFuture) {
      assert.equal(firstFuture.isNext, true);
      assert.equal(wb1.nextTask?.handle, firstFuture.handle);
      assert.equal(wb1.nextTask?.recommendedTime, firstFuture.recommendedTime);
    }

    // 3. 决策「换号」后，这两个号的当日发帖任务应自动移除
    applyRescueDecision(db, { day: wb1.today, handles: ['low_a', 'low_b'], decision: 'abandon' });
    const wb2 = buildOpsWorkbench(db, dir, { now, autoDetectShifts: false });
    assert.equal(wb2.todaySlots.some(s => s.handle === 'low_a'), false);
    assert.equal(wb2.todaySlots.some(s => s.handle === 'low_b'), false);
    const abandonGroupAfter = wb2.rescueGroups.find(g => g.decision === 'consider_abandon');
    assert.equal(abandonGroupAfter.allDecided, true);
    assert.equal(abandonGroupAfter.unifiedDecision, 'abandon');

    // 4. 撤销决策后，发帖任务恢复
    applyRescueDecision(db, { day: wb1.today, handles: ['low_a'], decision: 'clear' });
    const wb3 = buildOpsWorkbench(db, dir, { now, autoDetectShifts: false });
    assert.equal(wb3.todaySlots.some(s => s.handle === 'low_a'), true);
    assert.equal(wb3.todaySlots.some(s => s.handle === 'low_b'), false);

    // 5. 批量跳过过点任务
    const overdueItems = wb3.todaySlots.filter(s => s.isOverdue).map(s => ({ handle: s.handle, taskType: 'post', slotKey: s.slotKey }));
    if (overdueItems.length) {
      batchCheckin(db, { day: wb1.today, items: overdueItems, done: true, note: 'skipped' });
      const wb4 = buildOpsWorkbench(db, dir, { now, autoDetectShifts: false });
      assert.equal(wb4.counts.overdueCount, 0);
    }
  } finally {
    cleanup();
  }
});

test('方案 1B + 7A：观察号一键浏览器登录自动落盘与 AI 悬浮助手只读问答闭环', async () => {
  const { dir, db, cleanup } = makeEnv();
  const key = 'test-ops-ux-1234567890';
  seedAccount(db, { handle: 'chat_acc', displayName: '测试主力号', followers: 3600, addedAt: '2026-09-01' });
  seedPost(db, { postId: 'ch1', handle: 'chat_acc', createdAt: '2026-12-04T04:00:00Z', text: '爆款测试内容', impressions: 8200 });
  writeAiConfig(dir, { baseUrl: 'https://mock.ai.local/v1', apiKey: 'sk-test-secret', model: 'mock-gpt', enabled: true });

  // 验证 extractXCookies 纯函数（严防 evilx.com 域名绕过）
  const evilExtracted = extractXCookies([
    { domain: 'evilx.com', name: 'auth_token', value: 'evil_token_1234567890' },
    { domain: 'evilx.com', name: 'ct0', value: 'evil_ct0_1234567890' },
  ]);
  assert.equal(evilExtracted, null);

  const extracted = extractXCookies([
    { domain: '.x.com', name: 'auth_token', value: 'token_abc_12345678901234567890' },
    { domain: '.x.com', name: 'ct0', value: 'ct0_xyz_12345678901234567890' },
  ]);
  assert.equal(extracted.authToken, 'token_abc_12345678901234567890');
  assert.equal(extracted.ct0, 'ct0_xyz_12345678901234567890');

  // 验证 SOP ID 大小写规范化查重
  const sop1 = upsertSopTemplate(dir, { id: 'Custom_Case', name: '大小写策略1' });
  const sop2 = upsertSopTemplate(dir, { id: 'custom_case', name: '大小写策略2' });
  assert.equal(sop1.template.id, 'custom_case');
  assert.equal(sop2.templates.length, sop1.templates.length);
  assert.equal(sop2.template.name, '大小写策略2');

  // 注入离线 mock 浏览器登录控制器与 mock AI fetch
  const fakeListeners = new Map();
  const fakeProc = {
    exitCode: null,
    signalCode: null,
    kill() { this.exitCode = 0; },
    once(ev, fn) { fakeListeners.set(ev, fn); },
  };
  let pollCount = 0;
  const fakeObsCtrl = createObserverLoginController({
    detectChrome: () => '/fake/chrome',
    spawnImpl: () => fakeProc,
    pollCookies: async () => {
      pollCount += 1;
      if (pollCount >= 1) {
        return { authToken: 'captured_auth_token_9999999999', ct0: 'captured_ct0_8888888888' };
      }
      return null;
    },
  });

  let capturedAiPayload = null;
  const fakeFetch = async (_url, opts) => {
    capturedAiPayload = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return { choices: [{ message: { content: '测试主力号近 7 天曝光 8200，表现稳健。' } }] };
      },
    };
  };

  const appRoot = path.resolve(import.meta.dirname, '..');
  const handler = createHandler({ appRoot, dataDir: dir, key, db, fetchImpl: fakeFetch, observerLoginCtrl: fakeObsCtrl });
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const login = await fetch(`${base}/?key=${key}`, { redirect: 'manual' });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const headers = { cookie, origin: base, 'content-type': 'application/json' };

    // 1a. 非法代理格式必须被拒绝
    const badProxyRes = await fetch(`${base}/api/observers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'browser_login_start', label: 'bad', proxy: 'http://bad proxy --flag' }),
    });
    assert.equal(badProxyRes.status, 400);

    // 1b. 触发一键浏览器登录并等待自动抓取落盘
    const startRes = await fetch(`${base}/api/observers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'browser_login_start', label: '自动观察号A' }),
    });
    assert.equal(startRes.status, 200);
    const startJson = await startRes.json();
    assert.equal(startJson.login.state, 'waiting');

    // 等待一轮 1.5s 轮询触发捕获
    await new Promise(resolve => setTimeout(resolve, 1800));
    const stRes = await fetch(`${base}/api/observers/login-status`, { headers: { cookie } });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.login.state, 'captured');
    assert.equal(stJson.observers.total, 1);
    assert.equal(stJson.observers.items[0].label, '自动观察号A');
    // 绝不回显明文 token
    assert.equal(JSON.stringify(stJson).includes('captured_auth_token_9999999999'), false);

    // 2. AI 悬浮助手只读问答（个人模式 & 团队模式物理隔离）
    const chatRes = await fetch(`${base}/api/ai`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'chat', question: '哪个号表现最好？', mode: 'personal', page: 'ops' }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.ok, true);
    assert.match(chatJson.reply, /测试主力号/);
    assert.match(capturedAiPayload.messages[0].content, /测试主力号/);

    const teamChatRes = await fetch(`${base}/api/ai`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'chat', question: '团队本周表现如何？', mode: 'team', page: 'team-overview' }),
    });
    assert.equal(teamChatRes.status, 200);
    assert.equal(capturedAiPayload.messages[0].content.includes('测试主力号'), false, '团队 AI 问答不得混入未进团队的个人号');
    assert.match(capturedAiPayload.messages[0].content, /"mode":"team"/);
  } finally {
    fakeObsCtrl.cancel();
    await new Promise(resolve => server.close(resolve));
    cleanup();
  }
});

test('前端运营工作台脚本语法完整解析且矩阵页 AI 建议已迁移归位', () => {
  const root = path.resolve(import.meta.dirname, '..');
  for (const rel of ['web/ops.js', 'web/mt.js', 'web/editorial.js', 'web/app.js', 'web/team.js']) {
    const code = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotThrow(() => new Function(code), `${rel} 存在语法错误`);
  }
  const mtJs = fs.readFileSync(path.join(root, 'web/mt.js'), 'utf8');
  assert.match(mtJs, /\['#\/ops',\s*'运营',\s*'ops'\]/);
  const edJs = fs.readFileSync(path.join(root, 'web/editorial.js'), 'utf8');
  assert.doesNotMatch(edJs, /renderBriefing\(O\.briefing\)/);
  assert.match(edJs, /跌破百播/);
  assert.match(edJs, /低权外链/);
  const opsJs = fs.readFileSync(path.join(root, 'web/ops.js'), 'utf8');
  assert.match(opsJs, /今日 AI 建议/);
  assert.doesNotMatch(opsJs, /红牌纯绿/);
  assert.match(opsJs, /\/api\/ops\/export-playbook/);
  const teamJs = fs.readFileSync(path.join(root, 'web/team.js'), 'utf8');
  assert.match(teamJs, /obs-guide-open/);
  assert.match(teamJs, /obs-browser-login/);
  const appJs = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
  assert.match(appJs, /ai-fab-btn/);
  assert.match(appJs, /全局系统底座/);
});
