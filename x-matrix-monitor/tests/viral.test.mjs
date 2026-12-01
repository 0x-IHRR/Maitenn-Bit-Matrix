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
  assert.equal(context.metricCell(null), '<span style="color:var(--t3)">未获取</span>');
  assert.equal(context.metricCell(0, '1/2 03:04'), '0<div class="fine">1/2 03:04</div>');
  const chips = context.viralChips({ absolute: true, relative: true });
  assert.equal(chips, '<span class="st-chip failed">爆款</span>');
  assert.equal(chips.includes('甲'), false);
  assert.equal(chips.includes('乙'), false);
  assert.equal(chips.includes('title='), false);
  assert.equal(context.sourceText, undefined);
  assert.equal(context.viralChips({ absolute: 0, relative: 0 }), '');
  assert.equal(context.viralChips({ absolute: false, relative: false }), '');
  assert.equal(context.viralChips({ absolute: 0, relative: 4 }), '<span class="st-chip awaiting_user">爆款 4</span>');
  assert.equal(context.viralChips({ absolute: 5, relative: 0 }), '<span class="st-chip failed">爆款 5</span>');
  assert.equal(context.viralChips({ absolute: true, relative: false }), '<span class="st-chip failed">爆款</span>');
  const same = context.viralChips({ absolute: 2, relative: 2 });
  assert.equal(same, '<span class="st-chip failed">爆款 2</span>');
  assert.equal((same.match(/爆款/g) || []).length, 1);
  const different = context.viralChips({ absolute: 1, relative: 3 });
  assert.equal(different, '<span class="st-chip failed">爆款 1</span> <span class="st-chip awaiting_user">爆款 3</span>');
  assert.match(different, /爆款 1/);
  assert.match(different, /爆款 3/);
  assert.doesNotMatch(different, /爆款 0/);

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

test('页面不再出现命令行、来源和口径说明', () => {
  const web = ['app.js', 'editorial.js', 'metrics.js', 'mt.js', 'index.html']
    .map(name => fs.readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8'))
    .join('\n');
  const gone = [
    '这个页面不公开',
    '只读公开数据',
    '数据源',
    '空着的指标',
    '只读已有快照',
    '公开接口',
    '备用 CLI',
    '历史导入',
    'C 缓存',
    '浏览超过 20 万',
    '至少达到本号',
    '各号已有快照',
    '采样还不够',
    '矩阵号和对标号',
    '不带 @',
    'matrix 或 benchmark',
    '对标号最多 120',
    '历史还在',
    '已按库里的数重算',
    'quota.json',
    '封禁、查无此人或已失效',
    'ensure-server',
    '隧道基址',
    '公开数据不可得',
    '字段保留',
    'public-url.txt',
    '基础数据与后台指标分别记录',
    '名单 CSV',
    '日报不列',
    '问题分析和调整措施',
    'drama-weekly',
    '日报、周报、月报只重算',
    '这一档还没有复盘',
    '保留帖',
    '爆款(>20万)',
    '爆款(相对中位数)',
    '甲 ',
    '乙 ',
  ];
  for (const phrase of gone) assert.equal(web.includes(phrase), false, phrase);
  for (const phrase of ['还没有观察账号。', '这个周期没有在观察的号。', '还没有帖子。', '还没有运行记录', '没有冲突副本', '没有失效账号', '加载中…', '连不上本服务', '已添加', '已移出', '未获取', '未填写', '无快照', '每帖浏览中位数', '数据提醒', '上限 ']) {
    assert.equal(web.includes(phrase), true, phrase);
  }
  assert.equal(web.includes('<th>来源</th>'), false);
});
