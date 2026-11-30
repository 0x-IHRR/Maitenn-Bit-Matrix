import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { loadMatrix, loadPosts } from '../lib/matrix-query.mjs';
import { metricText, viralFlags } from '../lib/viral.mjs';

test('爆款两条口径：超过 20 万，或至少 5 倍中位数且不少于 5000', () => {
  assert.deepEqual(viralFlags(200000, [1000]), { absolute: false, relative: true });
  assert.deepEqual(viralFlags(200000, [50000]), { absolute: false, relative: false });
  assert.deepEqual(viralFlags(200001, [1000]), { absolute: true, relative: true });
  assert.deepEqual(viralFlags(22000, [1000, 2000, 3000, 4000]), { absolute: false, relative: true });
  assert.deepEqual(viralFlags(4999, [100]), { absolute: false, relative: false });
  assert.deepEqual(viralFlags(24999, [5000]), { absolute: false, relative: false });
  assert.deepEqual(viralFlags(25000, [5000]), { absolute: false, relative: true });
  assert.deepEqual(viralFlags(null, [1000]), { absolute: false, relative: false });
  assert.deepEqual(viralFlags(9000, []), { absolute: false, relative: false });
});

test('没取到的数显示未获取，不写成 0', () => {
  assert.equal(metricText(null), '未获取');
  assert.equal(metricText(undefined), '未获取');
  assert.equal(metricText(''), '未获取');
  assert.equal(metricText(0), '0');
  const code = fs.readFileSync(new URL('../web/metrics.js', import.meta.url), 'utf8');
  const context = { esc: (value) => String(value) };
  vm.createContext(context);
  vm.runInContext(code, context);
  assert.equal(context.metricText(null), '未获取');
  assert.equal(context.metricCell(null, 'A', false, ''), '<span style="color:var(--t3)">未获取</span><div class="fine">A 公开接口</div>');
  assert.match(context.viralChips({ absolute: true, relative: true }), /爆款\(>20万\)/);
  assert.match(context.viralChips({ absolute: true, relative: true }), /爆款\(相对中位数\)/);
  assert.equal(context.sourceText('A', true), 'C 缓存');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-viral-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const now = new Date('2026-11-30T04:00:00.000Z');
    db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES ('missing','solo','original',?,?, 'https://x.com/solo/status/missing', ?, ?)`).run(now.toISOString(), '没有浏览', now.toISOString(), now.toISOString());
    db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES ('missing','r','A',?,NULL,NULL)`).run(now.toISOString());
    const [post] = loadPosts(db, now);
    assert.equal(post.impressions, null);
    assert.equal(post.likes, null);
    assert.equal(metricText(post.impressions), '未获取');
    assert.deepEqual(post.viral, { absolute: false, relative: false });
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('矩阵快照超过 18 小时显示为缓存，对标是 36 小时', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-stale-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const now = new Date('2026-11-30T06:00:00.000Z');
    const insert = db.prepare(`INSERT INTO watchlist (handle, list, enabled, status, updated_at, updated_by) VALUES (?,? ,1,'ok',?,'test')`);
    const snap = db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES (?, 'r', 'A', ?, 10, 'ok')`);
    insert.run('fresh', 'matrix', now.toISOString());
    insert.run('oldmatrix', 'matrix', now.toISOString());
    insert.run('oldbench', 'benchmark', now.toISOString());
    snap.run('fresh', new Date(now.getTime() - 1 * 3600e3).toISOString());
    snap.run('oldmatrix', new Date(now.getTime() - 30 * 3600e3).toISOString());
    snap.run('oldbench', new Date(now.getTime() - 30 * 3600e3).toISOString());
    const rows = new Map(loadMatrix(db, now).map(row => [row.handle, row]));
    assert.equal(rows.get('fresh').stale, false);
    assert.equal(rows.get('oldmatrix').stale, true);
    assert.equal(rows.get('oldbench').stale, false);
    assert.equal(rows.get('fresh').followers, 10);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
