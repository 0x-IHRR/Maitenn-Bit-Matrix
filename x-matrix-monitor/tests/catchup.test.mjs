import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../lib/db.mjs';
import { ingestRun } from '../lib/ingest.mjs';
import { buildPlan } from '../lib/plan.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-catch-'));
}

function add(db, handle, list) {
  db.prepare(`INSERT INTO watchlist (handle, list, enabled, status, updated_at, updated_by) VALUES (?,?,1,'ok','2026-11-30T00:00:00.000Z','test')`).run(handle, list);
}

function ran(db, slot) {
  db.prepare(`INSERT INTO runs (run_id, source, lists, started_at, finished_at, calls, status, slot, slots) VALUES (?,?,?,?,'2026-11-30T02:00:00.000Z',1,'ok',?,?)`)
    .run(slot, 'A', '[]', '2026-11-30T01:40:00.000Z', slot, JSON.stringify([slot]));
}

function postHandles(plan) {
  return plan.calls.filter(call => call.call === 'get_users_posts').map(call => call.handle);
}

test('过了 10:00 矩阵早间没跑成时，矩阵号排在对标号前面一起补拉', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    add(db, 'matrixone', 'matrix');
    add(db, 'matrixtwo', 'matrix');
    add(db, 'benchone', 'benchmark');
    const plan = buildPlan({ db, now: new Date('2026-11-30T02:05:00.000Z'), dayLeft: 900 });
    assert.deepEqual(plan.lists, ['matrix', 'benchmark']);
    assert.equal(plan.slots.includes('2026-11-30#matrix-09:30'), true);
    assert.equal(plan.slots.includes('2026-11-30#benchmark-10:00'), true);
    const handles = postHandles(plan);
    assert.deepEqual(handles.slice(0, 2).sort(), ['matrixone', 'matrixtwo']);
    assert.equal(handles.at(-1), 'benchone');
    assert.ok(handles.indexOf('matrixone') < handles.indexOf('benchone'));
    assert.ok(handles.indexOf('matrixtwo') < handles.indexOf('benchone'));
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('配额不够时先保证矩阵号，对标号顺延', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    add(db, 'matrixone', 'matrix');
    add(db, 'benchone', 'benchmark');
    const tight = buildPlan({ db, now: new Date('2026-11-30T02:05:00.000Z'), dayLeft: 104 });
    assert.deepEqual(tight.lists, ['matrix']);
    assert.deepEqual(tight.deferred, ['benchmark']);
    assert.equal(tight.reason, 'benchmark-deferred');
    assert.equal(postHandles(tight).includes('benchone'), false);
    assert.equal(postHandles(tight).includes('matrixone'), true);
    assert.equal(tight.slots.includes('2026-11-30#benchmark-10:00'), false);
    const poorer = buildPlan({ db, now: new Date('2026-11-30T02:05:00.000Z'), dayLeft: 103 });
    assert.equal(poorer.action, 'skip');
    assert.equal(poorer.reason, 'skipped:quota');
    assert.equal(poorer.calls.length, 0);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('21:30 漏掉时补拉矩阵号；早间已经跑过的对标号不重复拉', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    add(db, 'matrixone', 'matrix');
    add(db, 'benchone', 'benchmark');
    ran(db, '2026-11-30#matrix-09:30');
    ran(db, '2026-11-30#benchmark-10:00');
    const evening = buildPlan({ db, now: new Date('2026-11-30T14:00:00.000Z'), dayLeft: 900 });
    assert.deepEqual(evening.lists, ['matrix']);
    assert.equal(evening.slots.includes('2026-11-30#matrix-21:30'), true);
    assert.equal(evening.slots.includes('2026-11-30#benchmark-10:00'), false);
    assert.deepEqual(postHandles(evening), ['matrixone']);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('晚上什么都没跑时，矩阵号仍然排在对标号前面，并且只拉一次', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    add(db, 'matrixone', 'matrix');
    add(db, 'benchone', 'benchmark');
    const plan = buildPlan({ db, now: new Date('2026-11-30T14:00:00.000Z'), dayLeft: 900 });
    assert.deepEqual(plan.lists, ['matrix', 'benchmark']);
    const handles = postHandles(plan);
    assert.deepEqual(handles, ['matrixone', 'benchone']);
    assert.equal(plan.slots.includes('2026-11-30#matrix-09:30'), true);
    assert.equal(plan.slots.includes('2026-11-30#matrix-21:30'), true);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('入库后已补的矩阵档不再重拉，顺延的对标档仍留着', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    add(db, 'matrixone', 'matrix');
    add(db, 'benchone', 'benchmark');
    const now = new Date('2026-11-30T02:05:00.000Z');
    const tight = buildPlan({ db, now, dayLeft: 104 });
    ingestRun({ db, dataDir: dir, plan: tight, rawDir: path.join(dir, 'missing-raw') });
    const stored = db.prepare('SELECT slots FROM runs WHERE run_id=?').get(tight.run_id);
    assert.equal(stored.slots.includes('2026-11-30#matrix-09:30'), true);
    assert.equal(stored.slots.includes('2026-11-30#benchmark-10:00'), false);
    const again = buildPlan({ db, now, dayLeft: 900 });
    assert.deepEqual(again.lists, ['benchmark']);
    assert.equal(again.slots.includes('2026-11-30#matrix-09:30'), false);
    assert.equal(again.slots.includes('2026-11-30#benchmark-10:00'), true);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
