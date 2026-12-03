import assert from 'node:assert/strict';
import test from 'node:test';
import { TABLE_NAMES, addColumn, openDatabase, transaction } from '../lib/db.mjs';
import { cell, line } from '../lib/csv.mjs';
import { growthOverDays, matrixRows } from '../lib/matrix-view.mjs';
import { identityOf, metricAliases, validMetric } from '../lib/metrics.mjs';
import { normalizeIdentity, postKey } from '../lib/post-link.mjs';
import { healthIssues, lastCompletedWeek, reviewsForPost } from '../lib/review.mjs';
import { dueSlot, randomIntervalMs, runPaced } from '../lib/schedule.mjs';
import { namedTunnelArgs, parseQuickTunnelUrl, quickTunnelArgs, writeTunnelFiles } from '../lib/tunnel.mjs';
import { DEFAULT_DATA_DIR, assertSafeDataDir, resolveConfig } from '../lib/config.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('建好方案里的表，并且不预填业务数据', () => {
  const db = openDatabase(':memory:');
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
  assert.deepEqual(names, [...TABLE_NAMES].sort());
  for (const name of TABLE_NAMES) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n, 0);
  db.prepare("INSERT INTO watchlist (handle, list) VALUES ('Abc', 'matrix')").run();
  assert.throws(() => db.prepare("INSERT INTO watchlist (handle, list) VALUES ('abc', 'benchmark')").run());
  db.close();
});

test('事务会回滚，补列可以重复执行', () => {
  const db = openDatabase(':memory:');
  assert.throws(() => transaction(db, () => {
    db.exec('CREATE TABLE demo (id INTEGER)');
    throw new Error('停');
  }));
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='demo'").get(), undefined);
  db.exec('CREATE TABLE demo (id INTEGER)');
  addColumn(db, 'demo', 'note', 'TEXT');
  addColumn(db, 'demo', 'note', 'TEXT');
  assert.equal(db.prepare('PRAGMA table_info(demo)').all().some(column => column.name === 'note'), true);
  db.close();
});

test('复制来的纯函数只处理 X，矩阵行不含环境和后台字段', async () => {
  assert.equal(identityOf('x', '@AlpitJ'), 'alpitj');
  assert.equal(normalizeIdentity('x', 'Joutigerkill'), 'joutigerkill');
  assert.throws(() => identityOf('x', 'bad handle'));
  assert.throws(() => identityOf('youtube', 'AlpitJ'));
  assert.equal(postKey('x', 'https://x.com/AlpitJ/status/2126703915400102222'), '2126703915400102222');
  assert.equal(postKey('instagram', 'https://x.com/AlpitJ/status/2126703915400102222'), null);
  assert.equal(validMetric(0), true);
  assert.equal(validMetric(-1), false);
  assert.equal(metricAliases.shares.includes('retweets'), true);
  assert.equal(cell('a"b'), '"a""b"');
  assert.equal(line(['handle', 'note'], { handle: 'a', note: 'b,c' }), 'a,"b,c"');
  assert.equal(growthOverDays([], 7, new Date('2026-11-30T01:30:00Z')), null);
  const rows = matrixRows([{ handle: 'AlpitJ', followers: 6, profileId: 'window', profileVisits: 9, linkClicks: 3, analytics: { impressions: 1 } }]);
  assert.equal(rows[0].followers, 6);
  assert.equal(rows[0].profileId, undefined);
  assert.equal(rows[0].profileVisits, undefined);
  assert.equal(rows[0].linkClicks, undefined);
  assert.equal(rows[0].analytics, undefined);
  assert.equal(dueSlot([9, 21], [], new Date('2026-11-30T01:30:00Z')), '2026-11-30#9');
  assert.equal(randomIntervalMs(3, 3, () => 0), 180000);
  const paced = [];
  await runPaced(['a', 'b'], { concurrency: 1, intervalMs: () => 0, sleep: async () => {}, worker: (item) => paced.push(item) });
  assert.deepEqual(paced, ['a', 'b']);
  assert.deepEqual(reviewsForPost({ post: {}, samples: [] }), []);
  assert.equal(typeof lastCompletedWeek(new Date('2026-11-30T01:30:00Z')).from, 'string');
  assert.deepEqual(healthIssues({ accounts: [] }), []);
  assert.equal(DEFAULT_DATA_DIR, path.join(os.homedir(), 'x-matrix-monitor-data'));
  assert.deepEqual(quickTunnelArgs(8791).slice(0, 3), ['tunnel', '--url', 'http://127.0.0.1:8791']);
  assert.equal(quickTunnelArgs(8791).includes('run'), false);
  assert.equal(namedTunnelArgs(8791, 'later')[1], '--no-autoupdate');
  assert.equal(parseQuickTunnelUrl('old https://old-name.trycloudflare.com\nnew https://new-name.trycloudflare.com'), 'https://new-name.trycloudflare.com');
});

test('数据目录须在仓库外或仓库内 data/ 下，不能写进源码目录', () => {
  const appRoot = path.resolve(import.meta.dirname, '..');
  assert.throws(() => assertSafeDataDir(appRoot, appRoot), /源码目录/);
  assert.throws(() => assertSafeDataDir(path.join(appRoot, 'lib'), appRoot), /源码目录/);
  assert.throws(() => assertSafeDataDir(path.join(appRoot, 'data-other'), appRoot), /源码目录/);
  assert.throws(() => assertSafeDataDir(path.join(appRoot, 'x-matrix-monitor-data'), appRoot), /源码目录/);
  const safe = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-safe-'));
  try {
    assert.doesNotThrow(() => assertSafeDataDir(safe, appRoot));
  } finally {
    fs.rmSync(safe, { recursive: true, force: true });
  }
  assert.doesNotThrow(() => assertSafeDataDir(path.join(appRoot, 'data'), appRoot));
  assert.doesNotThrow(() => assertSafeDataDir(path.join(appRoot, 'data', 'sub'), appRoot));
  assert.equal(resolveConfig({ dataDir: '~/xm-test-dir' }).dataDir, path.join(os.homedir(), 'xm-test-dir'));
});

test('隧道文件只在 public-url.txt 里放密钥', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-tunnel-'));
  try {
    const written = writeTunnelFiles(dataDir, { base: 'https://spine-test-9a13.trycloudflare.com/ignored', key: 'k'.repeat(43) });
    assert.equal(written.changed, true);
    const tunnel = fs.readFileSync(written.tunnelPath, 'utf8');
    const pub = fs.readFileSync(written.publicPath, 'utf8').trim();
    assert.equal(tunnel.includes('k'.repeat(43)), false);
    assert.equal(pub, `https://spine-test-9a13.trycloudflare.com/?key=${'k'.repeat(43)}`);
    assert.equal(fs.statSync(written.publicPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(written.tunnelPath).mode & 0o777, 0o600);
    const again = writeTunnelFiles(dataDir, { base: 'https://spine-test-9a13.trycloudflare.com', key: 'k'.repeat(43) });
    assert.equal(again.changed, false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
