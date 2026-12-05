import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { computeKpiProgress, kpiPeriodWindow, readKpiConfig, writeKpiConfig } from '../lib/kpi.mjs';
import { generateAiBriefing, readAiConfig, writeAiConfig } from '../lib/ai-briefing.mjs';
import { buildHourlyHeatmap, detectAnomalies } from '../lib/insights.mjs';
import { loadMatrixBundle, loadPausedAccounts } from '../lib/matrix-query.mjs';
import { writeTelegramConfig } from '../lib/notify.mjs';
import { getAutostartStatus, inspectTwitterEnv, loadCalendarMonth, loadPostDetail, saveSyncSchedule, setAutostart } from '../lib/ops.mjs';
import { dueWork, readSyncSchedule, writeSyncSchedule } from '../lib/plan.mjs';
import { syncPlist } from '../lib/plist.mjs';
import { buildReport } from '../lib/reports.mjs';
import { applyReminderAction, dispatchDueRemindersToTelegram, evaluateReminders } from '../lib/reminders.mjs';
import { pauseAccount, resumeAccount, setLifecycle, updateNote } from '../lib/watchlist.mjs';
import { startServer } from '../server.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-p2-'));
}

test('月度 KPI 周期窗口支持每月 1 号与自定义起算日，且仅统计自有矩阵曝光', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    // 1. 12 月 4 日，按每月 1 号起算 -> 12/01 ~ 12/31
    const w1 = kpiPeriodWindow(new Date('2026-12-04T04:00:00Z'), 1);
    assert.equal(w1.periodStart, '2026-12-01');
    assert.equal(w1.periodEnd, '2026-12-31');
    assert.equal(w1.daysElapsed, 4);

    // 2. 12 月 4 日，按每月 15 号起算 -> 11/15 ~ 12/14
    const w15 = kpiPeriodWindow(new Date('2026-12-04T04:00:00Z'), 15);
    assert.equal(w15.periodStart, '2026-11-15');
    assert.equal(w15.periodEnd, '2026-12-14');

    const now = new Date('2026-12-04T04:00:00Z');
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('m1', 'matrix', '短剧', '越界短剧', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('b1', 'benchmark', '对标', '对标大号', 1, 'ok', ?, 'test')`).run(now.toISOString());
    const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, ?, 'original', ?, ?, ?, ?, ?)`);
    const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES (?, 'r1', 'A', ?, ?, 10)`);

    addPost.run('p1', 'm1', '2026-12-02T04:00:00Z', '自有帖1', 'https://x.com/m1/status/1', now.toISOString(), now.toISOString());
    addSnap.run('p1', now.toISOString(), 600000);
    // 对标号有 500 万曝光，绝不能算进自有 KPI
    addPost.run('p2', 'b1', '2026-12-02T05:00:00Z', '对标帖', 'https://x.com/b1/status/2', now.toISOString(), now.toISOString());
    addSnap.run('p2', now.toISOString(), 5000000);

    writeKpiConfig(dir, { monthlyImpressionsTarget: 3000000, cycleStartDay: 1 });
    assert.equal(readKpiConfig(dir).monthlyImpressionsTarget, 3000000);

    const prog = computeKpiProgress(db, dir, now);
    assert.equal(prog.configured, true);
    assert.equal(prog.actual, 600000);
    assert.equal(prog.remaining, 2400000);
    assert.equal(prog.exceeded, 0);
    assert.equal(prog.pct, 20);
    assert.equal(prog.dailyNeeded > 0, true);

    // 调低目标验证超额完成分支
    writeKpiConfig(dir, { monthlyImpressionsTarget: 500000, cycleStartDay: 1 });
    const over = computeKpiProgress(db, dir, now);
    assert.equal(over.remaining, 0);
    assert.equal(over.exceeded, 100000);
    assert.equal(over.pct, 120);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadPostDetail 返回完整正文、多点采样走势与同号中位倍数', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const now = new Date('2026-12-04T04:00:00Z');
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('m1', 'matrix', '短剧', '越界短剧', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('t1','m1','original','2026-12-02T01:00:00Z','完整测试正文 #短剧','https://x.com/m1/status/t1',?,?)`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('t2','m1','original','2026-12-01T01:00:00Z','对比帖','https://x.com/m1/status/t2',?,?)`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, bookmarks) VALUES ('t1','r1','A','2026-12-02T02:00:00Z',1000,20,5)`).run();
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, bookmarks) VALUES ('t1','r2','A','2026-12-03T02:00:00Z',5000,120,50)`).run();
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, bookmarks) VALUES ('t2','r2','A','2026-12-03T02:00:00Z',1000,10,2)`).run();

    const detail = loadPostDetail(db, 't1', now);
    assert.equal(detail.text, '完整测试正文 #短剧');
    assert.equal(detail.hasHashtag, true);
    assert.equal(detail.snapshots.length, 2);
    assert.equal(detail.snapshots[0].impressions, 1000);
    assert.equal(detail.snapshots[1].impressions, 5000);
    assert.equal(detail.peerMedian, 1000);
    assert.equal(detail.ratioToMedian, 5);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('inspectTwitterEnv 正确识别未安装、未登录与已登录三种环境状态', async () => {
  const missing = await inspectTwitterEnv({
    twitterBin: 'missing-bin',
    runner: async () => ({ code: 127, missing: true, stdout: '', stderr: 'ENOENT' }),
  });
  assert.equal(missing.installed, false);
  assert.equal(missing.authenticated, false);

  const unauth = await inspectTwitterEnv({
    runner: async (_b, args) => args[0] === '--version'
      ? { code: 0, stdout: 'twitter, version 0.8.5\n', stderr: '' }
      : { code: 1, stdout: JSON.stringify({ ok: false, error: { message: 'Not logged in' } }), stderr: '' },
  });
  assert.equal(unauth.installed, true);
  assert.equal(unauth.authenticated, false);

  const ok = await inspectTwitterEnv({
    runner: async (_b, args) => args[0] === '--version'
      ? { code: 0, stdout: 'twitter, version 0.8.5\n', stderr: '' }
      : { code: 0, stdout: JSON.stringify({ ok: true, data: { authenticated: true, user: { screenName: 'dizionei', name: 'Test' } } }), stderr: '' },
  });
  assert.equal(ok.installed, true);
  assert.equal(ok.authenticated, true);
  assert.equal(ok.username, 'dizionei');
});

test('第 2 期本机接口 /api/kpi /api/telegram /api/ops /api/post 与缓存失效闭环', async () => {
  const dir = tempDir();
  let sentText = '';
  const started = await startServer({
    dataDir: dir,
    port: 0,
    envRunner: async (_b, args) => args[0] === '--version'
      ? { code: 0, stdout: 'twitter, version 0.8.5\n', stderr: '' }
      : { code: 0, stdout: JSON.stringify({ ok: true, data: { authenticated: true, user: { screenName: 'demo_cli' } } }), stderr: '' },
    fetchImpl: async (_url, init) => {
      sentText = JSON.parse(init.body).text;
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  try {
    const base = `http://127.0.0.1:${started.port}`;
    const headers = { cookie: `xm_key=${started.key}`, origin: base, 'content-type': 'application/json' };

    // 1. KPI 设置并验证 /api/status 立刻更新（缓存失效）
    const kpiRes = await fetch(`${base}/api/kpi`, { method: 'POST', headers, body: JSON.stringify({ monthlyImpressionsTarget: 3000000, cycleStartDay: 10 }) });
    assert.equal(kpiRes.status, 200);
    const st1 = await (await fetch(`${base}/api/status`, { headers: { cookie: `xm_key=${started.key}` } })).json();
    assert.equal(st1.kpi.target, 3000000);
    assert.equal(st1.kpi.cycleStartDay, 10);

    // 2. Telegram 保存绝不回显 Token 明文，且支持留空保留原值 + 测试发送
    const tgSave = await fetch(`${base}/api/telegram`, { method: 'POST', headers, body: JSON.stringify({ enabled: true, botToken: '123456:SECRET_TOKEN', chatId: '987654' }) });
    assert.equal(tgSave.status, 200);
    const tgBody = await tgSave.json();
    assert.equal(tgBody.telegram.hasToken, true);
    assert.equal(JSON.stringify(tgBody).includes('SECRET_TOKEN'), false);

    const tgTest = await fetch(`${base}/api/telegram`, { method: 'POST', headers, body: JSON.stringify({ action: 'test' }) });
    assert.equal(tgTest.status, 200);
    assert.equal(sentText.includes('测试消息'), true);

    // 3. Twitter CLI 环境体检
    const envRes = await fetch(`${base}/api/ops`, { method: 'POST', headers, body: JSON.stringify({ action: 'env_check' }) });
    assert.equal(envRes.status, 200);
    assert.equal((await envRes.json()).env.username, 'demo_cli');

    // 4. 单帖详情 404 检查
    const missPost = await fetch(`${base}/api/post?id=nope`, { headers: { cookie: `xm_key=${started.key}` } });
    assert.equal(missPost.status, 404);

    // 5. 脱敏诊断日志接口：返回完整运行诊断，且绝不泄露密钥、Token、ChatId 或本机用户目录
    fs.writeFileSync(path.join(dir, 'server.err.log'), 'cookie: auth_token=abc123456; ct0=xyz987654; Bearer secret_jwt_token\n');
    const diagRes = await fetch(`${base}/api/diagnostics`, { headers: { cookie: `xm_key=${started.key}` } });
    assert.equal(diagRes.status, 200);
    const diagBody = await diagRes.json();
    assert.equal(diagBody.text.includes('脱敏诊断报告'), true);
    assert.equal(diagBody.text.includes(started.key), false);
    assert.equal(diagBody.text.includes('SECRET_TOKEN'), false);
    assert.equal(diagBody.text.includes('987654'), false);
    assert.equal(diagBody.text.includes('abc123456'), false);
    assert.equal(diagBody.text.includes('xyz987654'), false);
    assert.equal(diagBody.text.includes('secret_jwt_token'), false);
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('第 3 期独立 AI API 配置、安全不回显 Key 与生成大白话运营建议闭环', async () => {
  const dir = tempDir();
  let calledUrl = '';
  let calledAuth = '';
  const started = await startServer({
    dataDir: dir,
    port: 0,
    fetchImpl: async (url, init) => {
      calledUrl = String(url);
      calledAuth = init.headers.authorization || '';
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: '```json\n{"headline":"自有号近7天起量平稳，短剧号领跑","do_more":["发帖后30分钟内自评1条，每天回复15条对标帖"],"do_less":["暂停正文直贴外链3天"],"watch":["盯紧越界短剧日曝光"]}\n```',
            },
          }],
        }),
      };
    },
  });
  try {
    const base = `http://127.0.0.1:${started.port}`;
    const headers = { cookie: `xm_key=${started.key}`, origin: base, 'content-type': 'application/json' };

    // 非法 URL 应拒绝
    const bad = await fetch(`${base}/api/ai`, { method: 'POST', headers, body: JSON.stringify({ baseUrl: 'ftp://bad', model: 'm', apiKey: 'k' }) });
    assert.equal(bad.status, 400);

    // 正常保存，不回显 API Key 明文
    const saveRes = await fetch(`${base}/api/ai`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: true, baseUrl: 'https://api.deepseek.com/v1/', model: 'deepseek-chat', apiKey: 'sk-super-secret-999' }),
    });
    assert.equal(saveRes.status, 200);
    const saveBody = await saveRes.json();
    assert.equal(saveBody.ai.enabled, true);
    assert.equal(saveBody.ai.hasKey, true);
    assert.equal(JSON.stringify(saveBody).includes('sk-super-secret-999'), false);

    // 留空 Key 修改模型名应保留原 Key
    const updateRes = await fetch(`${base}/api/ai`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: true, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner', apiKey: '' }),
    });
    assert.equal(updateRes.status, 200);
    assert.equal(readAiConfig(dir).apiKey, 'sk-super-secret-999');
    assert.equal(readAiConfig(dir).model, 'deepseek-reasoner');

    // 一键生成运营建议并写回 briefing.json（自动剥离 Markdown 代码块）
    const genRes = await fetch(`${base}/api/ai`, { method: 'POST', headers, body: JSON.stringify({ action: 'generate' }) });
    assert.equal(genRes.status, 200);
    const genBody = await genRes.json();
    assert.equal(calledUrl, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(calledAuth, 'Bearer sk-super-secret-999');
    assert.equal(genBody.briefing.headline.includes('自有号近7天起量平稳'), true);
    assert.equal(genBody.briefing.dataWindow.includes('deepseek-reasoner'), true);

    // Ollama 本地地址允许免 Key 保存
    writeAiConfig(dir, { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b', apiKey: '' });
    assert.equal(readAiConfig(dir).enabled, true);

    // 验证 generateAiBriefing 直接调用同样正常
    const db = started.db;
    const direct = await generateAiBriefing({
      db,
      dataDir: dir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{"headline":"本地模型结论","do_more":["晚8点发2帖"],"do_less":["少发外链"]}' } }] }),
      }),
    });
    assert.equal(direct.headline, '本地模型结论');
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('账号暂搁/恢复保留历史数据但不计入主盘与 KPI，且 4 维异常归因线索有效', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const now = new Date('2026-12-04T04:00:00Z');
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, last_ok_at, updated_at, updated_by) VALUES ('m1', 'matrix', '短剧', '越界短剧', 1, 'ok', ?, ?, 'test')`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, last_ok_at, updated_at, updated_by) VALUES ('m2', 'matrix', '真人', '暂搁测试号', 1, 'ok', ?, ?, 'test')`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('p1','m1','original','2026-12-02T01:00:00Z','主号帖','https://x.com/m1/status/1',?,?)`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('p2','m2','original','2026-12-02T02:00:00Z','暂搁帖','https://x.com/m2/status/2',?,?)`).run(now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES ('p1','r1','A',?,1000,10)`).run(now.toISOString());
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES ('p2','r1','A',?,2000,20)`).run(now.toISOString());

    pauseAccount(db, dir, 'm2', '疑似限流暂搁');
    const bundle = loadMatrixBundle(db, now);
    assert.equal(bundle['7d'].summary.accounts, 1);
    assert.equal(bundle['7d'].summary.impressions, 1000);
    const paused = loadPausedAccounts(db, now);
    assert.equal(paused.length, 1);
    assert.equal(paused[0].reason, '疑似限流暂搁');
    assert.equal(paused[0].impressions30, 2000);

    resumeAccount(db, dir, 'm2');
    const afterResume = loadMatrixBundle(db, now);
    assert.equal(afterResume['7d'].summary.accounts, 2);
    assert.equal(afterResume['7d'].summary.impressions, 3000);

    // 养号中保留在主盘但带 gap='养号中'；归档移出主盘并收纳在 pausedAccounts
    setLifecycle(db, dir, 'm2', 'warming');
    const warmingRow = loadMatrixBundle(db, now)['7d'].rows.find(r => r.identity === 'm2');
    assert.equal(warmingRow.gap, '养号中');
    setLifecycle(db, dir, 'm2', 'archived', '历史项目归档');
    const archivedList = loadPausedAccounts(db, now);
    assert.equal(archivedList.length, 1);
    assert.equal(archivedList[0].status, 'archived');
    assert.equal(archivedList[0].reason, '历史项目归档');

    // 4 维归因线索测试（外链升高 + 0 评论 + 搜索不可见叠加 + 大盘正常）
    const posts = [
      { createdAt: '2026-12-03T10:00:00Z', impressions: 40, replies: 0, text: '快看 https://evil.example/a #a #b #c #d' },
      { createdAt: '2026-12-03T09:00:00Z', impressions: 50, replies: 0, text: '快看 https://evil.example/b #a #b #c #d' },
      { createdAt: '2026-12-03T08:00:00Z', impressions: 60, replies: 0, text: '快看 https://evil.example/c #a #b #c #d' },
      { createdAt: '2026-12-02T08:00:00Z', impressions: 5000, replies: 0, text: '正常纯文字' },
      { createdAt: '2026-12-01T08:00:00Z', impressions: 6000, replies: 0, text: '正常纯文字' },
      { createdAt: '2026-11-30T08:00:00Z', impressions: 7000, replies: 0, text: '正常纯文字' },
      { createdAt: '2026-11-29T08:00:00Z', impressions: 8000, replies: 0, text: '正常纯文字' },
    ];
    const tags = detectAnomalies({ search_visible: 0 }, posts, now, { totalActive: 5, activeHealthy: 3, peerMedian7d: 4000 });
    const th = tags.find(t => t.code === 'suspected_throttle');
    assert.equal(Array.isArray(th.clues) && th.clues.length >= 2, true);
    assert.equal(th.clues.some(c => c.includes('大盘排除')), true);
    assert.equal(th.clues.some(c => c.includes('外链')), true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('定时工作提醒默认空白、支持到期弹窗/已完成/稍后提醒与 Telegram 同步，以及开机自启开关', async () => {
  const dir = tempDir();
  try {
    // 2026-12-04 是周五（dayOfWeek=5）
    const fri = new Date('2026-12-04T02:00:00Z');
    assert.equal(evaluateReminders(dir, fri).items.length, 0);

    const added = applyReminderAction(dir, {
      action: 'add',
      title: '填写本周矩阵周报',
      scheduleType: 'weekly',
      dayOfWeek: 5,
      url: 'https://docs.example.com/weekly',
      notifyTelegram: true,
    }, fri);
    assert.equal(added.reminders.due.length, 1);
    assert.equal(added.reminders.popupDue.length, 1);

    // 同步推送到 Telegram 且同周期不重复推送
    writeTelegramConfig(dir, { botToken: '123:abc', chatId: '456', enabled: true });
    let tgCalls = 0;
    const mockFetch = async () => { tgCalls += 1; return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
    assert.equal((await dispatchDueRemindersToTelegram(dir, { now: fri, fetchImpl: mockFetch })).sent, 1);
    assert.equal((await dispatchDueRemindersToTelegram(dir, { now: fri, fetchImpl: mockFetch })).sent, 0);
    assert.equal(tgCalls, 1);

    // 今日稍后提醒：popupDue 归 0，但铃铛 due 仍在
    const snoozed = applyReminderAction(dir, { action: 'snooze_all' }, fri);
    assert.equal(snoozed.reminders.popupDue.length, 0);
    assert.equal(snoozed.reminders.due.length, 1);

    // 标记已完成：due 与 popupDue 全部归 0
    const done = applyReminderAction(dir, { action: 'complete', id: added.item.id }, fri);
    assert.equal(done.reminders.due.length, 0);
    assert.equal(done.reminders.unreadCount, 0);

    // 测试每 7 天（every_n_days）与每月最后一天（month_last_day）以及全部已读（complete_all）
    applyReminderAction(dir, {
      action: 'add',
      title: '每7天考核',
      scheduleType: 'every_n_days',
      intervalDays: 7,
      anchorDate: '2026-12-04',
      audience: '全员',
    }, fri);
    applyReminderAction(dir, {
      action: 'add',
      title: '月末月报',
      scheduleType: 'month_last_day',
      audience: '全员',
    }, fri);
    // 12-04 当天命中每 7 天，不命中月末
    assert.equal(evaluateReminders(dir, fri).due.some(r => r.title === '每7天考核'), true);
    assert.equal(evaluateReminders(dir, fri).due.some(r => r.title === '月末月报'), false);
    // 12-11（第 7 天）再次命中每 7 天
    assert.equal(evaluateReminders(dir, new Date('2026-12-11T02:00:00Z')).due.some(r => r.title === '每7天考核'), true);
    // 12-31 命中月末；2027-02-28 命中 2 月最后一天
    assert.equal(evaluateReminders(dir, new Date('2026-12-31T02:00:00Z')).due.some(r => r.title === '月末月报'), true);
    assert.equal(evaluateReminders(dir, new Date('2027-02-28T02:00:00Z')).due.some(r => r.title === '月末月报'), true);
    // 全部已读一键清零
    const allDone = applyReminderAction(dir, { action: 'complete_all' }, fri);
    assert.equal(allDone.reminders.unreadCount, 0);

    // macOS 开机自启开关在沙箱 LaunchAgents 目录内验证（不碰真实系统配置）
    if (process.platform === 'darwin') {
      const fakeAgents = path.join(dir, 'LaunchAgents');
      assert.equal(getAutostartStatus({ agentsDir: fakeAgents }).enabled, false);
      setAutostart(true, { dataDir: dir, port: 8791, agentsDir: fakeAgents, skipLaunchctl: true });
      assert.equal(getAutostartStatus({ agentsDir: fakeAgents }).enabled, true);
      setAutostart(false, { dataDir: dir, port: 8791, agentsDir: fakeAgents, skipLaunchctl: true });
      assert.equal(getAutostartStatus({ agentsDir: fakeAgents }).enabled, false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('按月日历懒加载、备注编辑、流量报剔除对标、搜索时间到时分与单帖重复快照去重', async () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const now = new Date('2026-12-04T04:00:00Z');
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('m1', 'matrix', '短剧', '自有短剧', 1, 'ok', ?, 'test')`).run(now.toISOString());
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('b1', 'benchmark', '对标', '对标大号', 1, 'ok', ?, 'test')`).run(now.toISOString());
    const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, ?, 'original', ?, ?, ?, ?, ?)`);
    const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, bookmarks) VALUES (?, ?, 'A', ?, ?, ?, ?)`);

    addPost.run('p_nov', 'm1', '2026-11-27T06:00:00Z', '11月自有帖', 'https://x.com/m1/status/1', now.toISOString(), now.toISOString());
    addPost.run('p_dec', 'm1', '2026-12-02T06:00:00Z', '12月自有帖', 'https://x.com/m1/status/2', now.toISOString(), now.toISOString());
    addPost.run('p_b1', 'b1', '2026-11-27T07:00:00Z', '11月对标帖', 'https://x.com/b1/status/3', now.toISOString(), now.toISOString());
    addSnap.run('p_nov', 'r1', '2026-11-27T08:00:00Z', 1200, 10, 2);
    // 同一分钟两条完全相同的快照，应自动合并为 1 条
    addSnap.run('p_dec', 'r1', '2026-12-04T00:20:05Z', 5000, 30, 5);
    addSnap.run('p_dec', 'r2', '2026-12-04T00:20:42Z', 5000, 30, 5);
    addSnap.run('p_dec', 'r3', '2026-12-04T02:30:00Z', 5800, 35, 6);
    addSnap.run('p_b1', 'r3', '2026-11-27T09:00:00Z', 990000, 1000, 200);

    // 1. 按月日历只含自有矩阵且严格按月切片
    const nov = loadCalendarMonth(db, '2026-11');
    const dec = loadCalendarMonth(db, '2026-12');
    assert.equal(nov.length, 1);
    assert.equal(nov[0].postId, 'p_nov');
    assert.equal(dec.length, 1);
    assert.equal(dec[0].postId, 'p_dec');
    assert.throws(() => loadCalendarMonth(db, '2026-13'), /01 到 12/);

    // 2. 单帖详情合并同分钟重复快照
    const detail = loadPostDetail(db, 'p_dec', now);
    assert.equal(detail.snapshots.length, 2);

    // 3. 流量周报（上周六~周五 11/21~11/27）严格剔除对标账号（99 万不计入）
    const weekRep = buildReport(db, 'week', now);
    assert.equal(weekRep.rows.length, 1);
    assert.equal(weekRep.rows[0].handle, 'm1');
    assert.equal(weekRep.impressions, 1200);

    // 4. 名单备注行内修改生效
    updateNote(db, dir, 'm1', '主力短剧测试号');
    const row = db.prepare('SELECT note FROM watchlist WHERE handle=?').get('m1');
    assert.equal(row.note, '主力短剧测试号');

    // 5. 异常搜索检测时间精确到时分
    const tags = detectAnomalies(
      { search_visible: 0, search_checked_at: '2026-12-03T17:42:10.000Z' },
      [{ createdAt: '2026-12-02T06:00:00Z', impressions: 500, replies: 1, text: '测试' }],
      now,
    );
    const hidden = tags.find(t => t.code === 'search_hidden');
    assert.equal(hidden.reasons.some(e => e.includes('2026-12-04 01:42')), true);

    // 6. 环比分析维度（近 7 天对比前 8~14 天，上周期有数据时精准算涨幅）
    db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES ('m1', 'r3', 'A', ?, 100, 'ok')`).run(now.toISOString());
    addPost.run('p_prev7', 'm1', '2026-11-24T06:00:00Z', '上7天帖', 'https://x.com/m1/status/p_prev7', now.toISOString(), now.toISOString());
    addSnap.run('p_prev7', 'r0', '2026-11-25T01:00:00Z', 3500, 20, 4);
    const momBundle = loadMatrixBundle(db, now);
    // 近 7 天（11/27 04:00Z ~ 12/04 04:00Z）有 p_nov(1200) + p_dec(5800) = 7000；上 7 天（11/20 ~ 11/27）有 p_prev7(3500) -> +100%
    assert.equal(momBundle['7d'].summary.impressions, 7000);
    assert.equal(momBundle['7d'].summary.mom.prevImpressions, 3500);
    assert.equal(momBundle['7d'].summary.mom.impressionsPct, 100);
    assert.equal(momBundle['7d'].summary.mom.postsPct, 100);
    // 30 天上周期无数据时 pct 为 null，绝不返回 Infinity
    assert.equal(momBundle['30d'].summary.mom.impressionsPct, null);
    // 14 天视图与环比已纳入 bundle
    assert.equal(momBundle['14d'].range, '14d');
    assert.equal(momBundle['14d'].summary.impressions, 10500);

    // 7. 热力图相对倍率防大号淹没：百万大号 03:00 仅 0.8x，小号 20:00 冲到 3.0x -> bestLiftHour 选 20:00
    const heat = buildHourlyHeatmap([
      { handle: 'big', createdAt: '2026-12-01T19:00:00Z', impressions: 80000 }, // 上海 03:00 (0.8x)
      { handle: 'big', createdAt: '2026-12-02T19:00:00Z', impressions: 80000 }, // 上海 03:00 (0.8x)
      { handle: 'big', createdAt: '2026-12-03T12:00:00Z', impressions: 100000 }, // 上海 20:00 (1.0x)
      { handle: 'big', createdAt: '2026-12-02T12:00:00Z', impressions: 120000 }, // 上海 20:00 (1.2x)
      { handle: 'small', createdAt: '2026-12-01T02:00:00Z', impressions: 1000 },
      { handle: 'small', createdAt: '2026-12-02T02:00:00Z', impressions: 1000 },
      { handle: 'small', createdAt: '2026-12-03T12:00:00Z', impressions: 3000 }, // 上海 20:00 (3.0x)
      { handle: 'small', createdAt: '2026-12-02T12:00:00Z', impressions: 3000 }, // 上海 20:00 (3.0x)
    ]);
    assert.equal(heat.bestLiftHour.hour, 20);
    assert.equal(heat.bestLiftHour.medianLift > 1.2, true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('复盘单号环比、收藏‰与自定义定时采集时段闭环', () => {
  const dir = tempDir();
  const agentsDir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-04T06:00:00Z'); // 上海 14:00
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES ('m1', 'matrix', '短剧', '主力短剧', 1, 'ok', ?, 'test')`).run(now.toISOString());
    const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, 'm1', 'original', ?, ?, ?, ?, ?)`);
    const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'r1', 'A', ?, ?, 20, 2, 1, 0, ?)`);
    // 前天 (12/2) 2000 浏览，昨天 (12/3) 3000 浏览 + 30 收藏 -> 单号浏览环比 +50%，收藏‰ = 10‰
    addPost.run('p_prev', '2026-12-02T04:00:00Z', '前天帖', 'https://x.com/m1/status/p_prev', now.toISOString(), now.toISOString());
    addSnap.run('p_prev', now.toISOString(), 2000, 10);
    addPost.run('p_yest', '2026-12-03T04:00:00Z', '昨天帖', 'https://x.com/m1/status/p_yest', now.toISOString(), now.toISOString());
    addSnap.run('p_yest', now.toISOString(), 3000, 30);

    const dayRep = buildReport(db, 'day', now);
    assert.equal(dayRep.rows[0].compare.impressions, 1000);
    assert.equal(dayRep.rows[0].compare.impressionsPct, 50);
    assert.equal(dayRep.rows[0].compare.prevImpressions, 2000);
    assert.equal(dayRep.bookmarkPermille, 10);

    // 定时采集时段读写、格式校验、dueWork 识别与 syncPlist 顺延 5 分钟生成
    const defSched = readSyncSchedule(dir);
    assert.deepEqual(defSched.matrix, ['09:30', '21:30']);
    assert.equal(defSched.isDefault, true);
    assert.throws(() => writeSyncSchedule(dir, { matrix: '25:99' }), /格式不对/);
    assert.throws(() => writeSyncSchedule(dir, { matrix: [] }), /至少需要/);

    const saved = saveSyncSchedule(
      { matrix: '13:30, 09:30, 18:30', benchmark: '10:00' },
      { dataDir: dir, port: 8791, agentsDir, skipLaunchctl: true },
    );
    assert.deepEqual(saved.schedule.matrix, ['09:30', '13:30', '18:30']);
    assert.equal(saved.schedule.isDefault, false);

    // 上海 14:00 时应识别 09:30、13:30 矩阵档与 10:00 对标档到期，18:30 未到期
    const due = dueWork(db, now, saved.schedule);
    assert.equal(due.slots.includes('2026-12-04#matrix-13:30'), true);
    assert.equal(due.slots.includes('2026-12-04#matrix-18:30'), false);

    const plist = syncPlist({ appRoot: '/tmp/app', dataDir: dir, port: 8791, twitterBin: 'twitter' }, saved.schedule);
    assert.equal(plist.includes('<integer>13</integer>\n      <key>Minute</key>\n      <integer>35</integer>'), true);
    assert.equal(plist.includes('<integer>18</integer>\n      <key>Minute</key>\n      <integer>35</integer>'), true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(agentsDir, { recursive: true, force: true });
  }
});
