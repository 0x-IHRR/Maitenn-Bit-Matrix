import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { backupDatabase, listBackups, restoreDatabase } from '../lib/backup.mjs';
import { openDatabase } from '../lib/db.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xm-backup-'));
}

test('备份可恢复，同一天不重复自动备份，只保留指定份数', () => {
  const dir = tempDir();
  const file = path.join(dir, 'monitor.db');
  const db = openDatabase(file);
  try {
    db.prepare(`INSERT INTO watchlist (handle, list, enabled, status, updated_at, updated_by) VALUES ('alpha_1','matrix',1,'ok','2026-11-30T00:00:00.000Z','test')`).run();
    const first = backupDatabase(db, dir, { keep: 2, force: true, now: new Date('2026-11-30T01:00:00.000Z') });
    const skipped = backupDatabase(db, dir, { keep: 2, now: new Date('2026-11-30T02:00:00.000Z') });
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.file, first.file);
    db.prepare(`INSERT INTO watchlist (handle, list, enabled, status, updated_at, updated_by) VALUES ('beta_1','matrix',1,'ok','2026-11-30T03:00:00.000Z','test')`).run();
    db.close();
    restoreDatabase(dir, first.file);
    const restored = openDatabase(file);
    try {
      assert.equal(restored.prepare(`SELECT handle FROM watchlist WHERE handle='alpha_1'`).get().handle, 'alpha_1');
      assert.equal(restored.prepare(`SELECT COUNT(*) AS n FROM watchlist WHERE handle='beta_1'`).get().n, 0);
    } finally { restored.close(); }
    const again = openDatabase(file);
    try {
      backupDatabase(again, dir, { keep: 2, force: true, now: new Date('2026-12-01T01:00:00.000Z') });
      backupDatabase(again, dir, { keep: 2, force: true, now: new Date('2026-12-02T01:00:00.000Z') });
      const names = listBackups(dir).map(item => item.name);
      assert.equal(names.length, 2);
      assert.equal(names.some(name => name.includes('2026-11-30')), false);
    } finally { again.close(); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('服务还在跑时拒绝恢复', () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    const backup = backupDatabase(db, dir, { force: true, now: new Date('2026-11-30T01:00:00.000Z') });
    fs.writeFileSync(path.join(dir, 'server.pid'), `${process.pid}\n`);
    assert.throws(() => restoreDatabase(dir, backup.file), /stop/);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
