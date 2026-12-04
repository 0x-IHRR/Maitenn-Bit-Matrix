import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { computeKpiProgress, kpiPeriodWindow, readKpiConfig, writeKpiConfig } from '../lib/kpi.mjs';
import { generateAiBriefing, readAiConfig, writeAiConfig } from '../lib/ai-briefing.mjs';
import { inspectTwitterEnv, loadPostDetail } from '../lib/ops.mjs';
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
