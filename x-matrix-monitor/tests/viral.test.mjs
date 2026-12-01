import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { loadMatrix, loadPosts } from '../lib/matrix-query.mjs';
import { buildReport } from '../lib/reports.mjs';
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
  const chip = (views, others = []) => context.viralChips(viralFlags(views, others));
  assert.equal(chip(9170, [530]), '');
  assert.equal(chip(200000, [1000]), '');
  assert.equal(chip(200001, [1000]), '<span class="st-chip failed">爆款</span>');
  assert.equal(chip(110491, []), '');
  assert.equal(chip(110491, [15195, 9402]), '');
  assert.equal(context.viralChips({ absolute: 0, relative: 4 }), '');
  assert.equal(context.viralChips({ absolute: false, relative: true }), '');
  assert.equal(context.viralChips({ absolute: 0, relative: 0 }), '');
  assert.equal(context.viralChips({ absolute: 3, relative: 9 }), '<span class="st-chip failed">爆款 3</span>');
  const shown = context.viralChips({ absolute: true, relative: true });
  assert.equal(shown, '<span class="st-chip failed">爆款</span>');
  assert.equal(shown.includes('甲'), false);
  assert.equal(shown.includes('乙'), false);
  assert.equal(shown.includes('title='), false);
  assert.equal(shown.includes('awaiting_user'), false);
  assert.equal(context.sourceText, undefined);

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

test('周报和帖子明细的爆款徽章只数超过 20 万', () => {
  const code = fs.readFileSync(new URL('../web/metrics.js', import.meta.url), 'utf8');
  const context = { esc: (value) => String(value) };
  vm.createContext(context);
  vm.runInContext(code, context);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-badge-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  const now = new Date('2026-11-30T06:00:00.000Z');
  const when = '2026-11-29T04:00:00.000Z';
  const addAccount = db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, status, updated_at, updated_by) VALUES (?, 'matrix', '短剧', '', 1, 'ok', ?, 'test')`);
  const addPost = db.prepare(`INSERT INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?,?, 'original', ?, ?, ?, ?, ?)`);
  const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes) VALUES (?, 'r', 'A', ?, ?, 1)`);
  const write = (handle, views) => {
    views.forEach((value, index) => {
      const id = `${handle}-${index}`;
      addPost.run(id, handle, when, id, `https://x.com/${handle}/status/${id}`, when, when);
      addSnap.run(id, when, value);
    });
  };
  try {
    for (const handle of ['pair', 'exact', 'over', 'lone', 'trio']) addAccount.run(handle, now.toISOString());
    write('pair', [9170, 530]);
    write('exact', [200000]);
    write('over', [200001]);
    write('lone', [110491]);
    write('trio', [110491, 15195, 9402]);
    const week = buildReport(db, 'week', now);
    const badge = (handle) => {
      const row = week.rows.find(item => item.handle === handle);
      return context.viralChips({ absolute: row.viralAbsolute, relative: row.viralRelative });
    };
    assert.equal(week.rows.find(row => row.handle === 'pair').viralRelative > 0, true);
    assert.equal(week.rows.find(row => row.handle === 'trio').viralRelative > 0, true);
    assert.equal(badge('pair'), '');
    assert.equal(badge('exact'), '');
    assert.equal(badge('lone'), '');
    assert.equal(badge('trio'), '');
    assert.equal(badge('over'), '<span class="st-chip failed">爆款 1</span>');
    assert.equal(context.viralChips({ absolute: 0, relative: week.viralRelative }), '');
    assert.equal(context.viralChips({ absolute: week.viralAbsolute, relative: week.viralRelative }), '<span class="st-chip failed">爆款 1</span>');
    const posts = new Map(loadPosts(db, now).map(post => [post.impressions, post]));
    assert.equal(context.viralChips(posts.get(9170).viral), '');
    assert.equal(context.viralChips(posts.get(200000).viral), '');
    assert.equal(context.viralChips(posts.get(200001).viral), '<span class="st-chip failed">爆款</span>');
    assert.equal(context.viralChips(posts.get(110491).viral), '');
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
