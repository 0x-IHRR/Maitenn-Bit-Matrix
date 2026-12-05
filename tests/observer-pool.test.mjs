import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { fetchPlan } from '../lib/fetch.mjs';
import { requestAllowed } from '../lib/guard.mjs';
import {
  createObserverSelector,
  listObserversPublic,
  observersPath,
  removeObserver,
  resetObserverCooldown,
  testObserver,
  upsertObserver,
} from '../lib/observer-pool.mjs';
import { buildDiagnosticsReport } from '../lib/ops.mjs';
import { buildPlan } from '../lib/plan.mjs';
import { addTeamAccount } from '../lib/team-accounts.mjs';
import { startServer } from '../server.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-obs-m2-'));
}

test('观察号池权限 600、接口严格脱敏、诊断日志不泄露 token/ct0/代理密码', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const pool = upsertObserver(dir, {
      label: '观察号1',
      authToken: 'super_secret_auth_token_123456',
      ct0: 'super_secret_ct0_abcdef987654',
      proxy: 'http://user1:proxy_pass_999@127.0.0.1:7890',
    });
    assert.equal(pool.mode, 'pool');
    assert.equal(pool.total, 1);
    assert.equal(fs.statSync(observersPath(dir)).mode & 0o777, 0o600);

    const pub = listObserversPublic(dir);
    const jsonText = JSON.stringify(pub);
    assert.equal(jsonText.includes('super_secret_auth_token_123456'), false);
    assert.equal(jsonText.includes('super_secret_ct0_abcdef987654'), false);
    assert.equal(jsonText.includes('proxy_pass_999'), false);
    assert.match(pub.items[0].proxy, /user1:\*\*\*@127\.0\.0\.1:7890/);

    // 模拟后端错误日志不小心打印了 token，脱敏诊断报告必须将其抹除
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'logs', 'server.err.log'),
      'ERR auth=super_secret_auth_token_123456 ct0=super_secret_ct0_abcdef987654 pass=proxy_pass_999\n',
    );
    const diag = buildDiagnosticsReport({ db, dataDir: dir });
    assert.equal(diag.includes('super_secret_auth_token_123456'), false);
    assert.equal(diag.includes('super_secret_ct0_abcdef987654'), false);
    assert.equal(diag.includes('proxy_pass_999'), false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('观察号轮询均衡分摊请求，遇到 429 自动熔断冷却 15 分钟并无缝切换下一个观察号完成采集', async () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const baseNow = new Date('2026-12-05T10:00:00+08:00');
  try {
    upsertObserver(dir, { id: 'obs_1', label: '观察号A', authToken: 'token_A_11111111', ct0: 'ct0_A_11111111' }, baseNow);
    upsertObserver(dir, { id: 'obs_2', label: '观察号B', authToken: 'token_B_22222222', ct0: 'ct0_B_22222222' }, baseNow);

    addTeamAccount(db, { handle: 'team_u1', owner: '成员甲', account_type: '短剧' }, { now: baseNow });
    addTeamAccount(db, { handle: 'team_u2', owner: '成员乙', account_type: 'AI' }, { now: baseNow });

    const plan = buildPlan({ db, now: baseNow, list: 'team', force: true });
    const seenTokens = [];
    let triggered429Once = false;

    const fakeRunner = async (_bin, args, opts = {}) => {
      const tok = opts?.env?.TWITTER_AUTH_TOKEN || '';
      seenTokens.push(tok);
      // 模拟观察号 A 首次请求触发 429 限流，应自动冷却并由观察号 B 接力重试成功
      if (tok === 'token_A_11111111' && !triggered429Once) {
        triggered429Once = true;
        return { code: 1, stdout: '', stderr: 'HTTP 429 Too Many Requests: rate limit exceeded' };
      }
      if (args[0] === 'user') {
        return {
          code: 0,
          stdout: JSON.stringify({ ok: true, data: { id: '1001', screenName: args[1], name: args[1], followers: 500, following: 10, tweets: 5 } }),
          stderr: '',
        };
      }
      if (args[0] === 'user-posts') {
        return { code: 0, stdout: JSON.stringify({ ok: true, data: [] }), stderr: '' };
      }
      return { code: 0, stdout: '{}', stderr: '' };
    };

    const selector = createObserverSelector(dir, { cooldownMinutes: 15, nowFn: () => baseNow });
    const fetched = await fetchPlan({
      dataDir: dir,
      plan,
      intervalMs: 0,
      runner: fakeRunner,
      observerSelector: selector,
    });
    assert.equal(fetched.skipped, false);
    assert.equal(seenTokens.includes('token_A_11111111'), true);
    assert.equal(seenTokens.includes('token_B_22222222'), true);

    // 观察号 A 已被挂上冷却期，观察号 B 为 ready
    const afterPool = listObserversPublic(dir, baseNow);
    const obsA = afterPool.items.find(i => i.id === 'obs_1');
    const obsB = afterPool.items.find(i => i.id === 'obs_2');
    assert.equal(obsA.state, 'cooldown');
    assert.ok(obsA.cooldownSecondsLeft > 800);
    assert.equal(obsB.state, 'ready');
    assert.ok(obsB.todayCalls >= 3);

    // 16 分钟后观察号 A 自动解冻恢复可用
    const later = new Date(baseNow.getTime() + 16 * 60 * 1000);
    assert.equal(listObserversPublic(dir, later).items.find(i => i.id === 'obs_1').state, 'ready');

    // 手动重置冷却与删除
    resetObserverCooldown(dir, 'obs_1', baseNow);
    assert.equal(listObserversPublic(dir, baseNow).items.find(i => i.id === 'obs_1').state, 'ready');
    const afterDel = removeObserver(dir, 'obs_2', baseNow);
    assert.equal(afterDel.total, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('团队采集调度：冻结号降频跳过 + LRU 轮转按配额分批续抓，绝不阻塞', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-12-05T10:00:00+08:00');
  try {
    // 1 个刚检测过的冻结号（2 天前更新，< 7 天，应被 frozen_cooldown 跳过）
    addTeamAccount(db, { handle: 'frozen_recent', owner: '成员甲', account_type: '短剧', status: 'suspended' }, { now });
    db.prepare(`UPDATE watchlist SET updated_at=? WHERE handle='frozen_recent'`).run('2026-12-03T10:00:00Z');
    // 1 个 10 天前检测过的冻结号（>= 7 天，应进入本轮复核）
    addTeamAccount(db, { handle: 'frozen_old', owner: '成员甲', account_type: '短剧', status: 'suspended' }, { now });
    db.prepare(`UPDATE watchlist SET updated_at=?, last_ok_at=? WHERE handle='frozen_old'`).run('2026-11-20T10:00:00Z', '2026-11-10T10:00:00Z');

    // 60 个活跃团队号，给不同的 last_ok_at 验证 LRU 顺序（从未抓过的和最旧的排在最前面）
    for (let i = 1; i <= 60; i += 1) {
      const h = `team_lru_${String(i).padStart(2, '0')}`;
      addTeamAccount(db, { handle: h, owner: '成员乙', account_type: 'AI' }, { now });
      if (i > 5) {
        const day = String(((i - 6) % 28) + 1).padStart(2, '0');
        db.prepare(`UPDATE watchlist SET last_ok_at=?, newest_id='100' WHERE handle=?`).run(`2026-11-${day}T08:00:00Z`, h);
      }
    }

    // 模拟待刷新旧帖存在且传入 dayLeft：LRU 预算必须与 estimateOf 严格一致，绝不反致 skipped:quota
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('old_p1', 'team_lru_01', 'original', '2026-12-03T04:00:00Z', 'hi', 'https://x.com/team_lru_01/status/1', ?, ?)`).run(now.toISOString(), now.toISOString());
    const plan = buildPlan({
      db,
      now,
      list: 'team',
      force: true,
      dayLeft: 150,
      teamConfig: { teamDayCap: 50, frozenCheckDays: 7 },
    });
    assert.equal(plan.action, 'run');
    assert.equal(plan.reason, 'team-lru-batched');
    assert.ok(plan.quota.estimated_calls <= 50);
    assert.equal(plan.skipped_accounts.some(s => s.handle === 'frozen_recent' && s.code === 'frozen_cooldown'), true);
    const plannedHandles = plan.accounts.map(a => a.handle);
    assert.equal(plannedHandles.includes('frozen_old'), true);
    // 前 5 个从未采集过（last_ok_at IS NULL）必须优先入选本轮
    for (let i = 1; i <= 5; i += 1) {
      assert.equal(plannedHandles.includes(`team_lru_${String(i).padStart(2, '0')}`), true);
    }
    assert.ok(plan.deferred_handles.length > 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('观察号池连通性测试与 /api/observers HTTP 接口端到端闭环', async () => {
  const dir = tempDir();
  const fakeEnvRunner = async (_bin, args, opts = {}) => {
    assert.equal(args[0], 'status');
    if (opts?.env?.TWITTER_AUTH_TOKEN === 'good_token_99999999') {
      return { code: 0, stdout: JSON.stringify({ ok: true, data: { authenticated: true, user: { screenName: 'obs_ok' } } }), stderr: '' };
    }
    return { code: 1, stdout: JSON.stringify({ ok: false, error: { message: '401 AuthenticationError' } }), stderr: '' };
  };

  const started = await startServer({ dataDir: dir, port: 0, seed: false, envRunner: fakeEnvRunner });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const login = await fetch(`${base}/?key=${encodeURIComponent(started.key)}`, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const headers = { cookie, 'content-type': 'application/json' };

    const addGood = await (await fetch(`${base}/api/observers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'upsert', id: 'o1', label: '健康观察号', authToken: 'good_token_99999999', ct0: 'ct0_good_99999999' }),
    })).json();
    assert.equal(addGood.ok, true);
    assert.equal(addGood.pool.total, 1);

    const tested = await (await fetch(`${base}/api/observers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'test', id: 'o1' }),
    })).json();
    assert.equal(tested.ok, true);
    assert.equal(tested.user.screenName, 'obs_ok');

    // 直接调用 testObserver 验证失效号标 auth_expired、429 标 cooldown 并写 cooldownUntil、且错误信息不泄露代理密码
    upsertObserver(dir, {
      id: 'o2',
      label: '失效观察号',
      authToken: 'bad_token_11111111',
      ct0: 'ct0_bad_11111111',
      proxy: 'http://u1:secret_p_88@1.2.3.4:8080',
    });
    const badRes = await testObserver({ dataDir: dir, id: 'o2', runner: fakeEnvRunner });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.pool.items.find(i => i.id === 'o2').state, 'auth_expired');

    const rateRunner = async () => ({ code: 1, stdout: '', stderr: 'HTTP 429 rate limit via http://u1:secret_p_88@1.2.3.4:8080 bad_token_11111111' });
    const rlRes = await testObserver({ dataDir: dir, id: 'o2', runner: rateRunner });
    assert.equal(rlRes.ok, false);
    assert.equal(rlRes.pool.items.find(i => i.id === 'o2').state, 'cooldown');
    assert.ok(rlRes.pool.items.find(i => i.id === 'o2').cooldownSecondsLeft > 800);
    assert.equal(rlRes.error.includes('secret_p_88'), false);
    assert.equal(rlRes.error.includes('bad_token_11111111'), false);

    // 验证 VPS allowedHosts 放行与未配置拦截
    assert.equal(requestAllowed({ headers: { host: 'team.example.com' } }, { port: 8791, allowedHosts: ['team.example.com'] }).ok, true);
    assert.equal(requestAllowed({ headers: { host: 'evil.example.com' } }, { port: 8791, allowedHosts: ['team.example.com'] }).ok, false);
  } finally {
    await new Promise(resolve => started.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
