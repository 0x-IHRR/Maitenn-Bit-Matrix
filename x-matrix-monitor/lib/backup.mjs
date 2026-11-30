// 每天一份一致的数据库副本。用 SQLite 的 VACUUM INTO，不另加依赖。
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';

function quote(file) {
  return `'${file.replaceAll("'", "''")}'`;
}

export function listBackups(dataDir) {
  const dir = path.join(dataDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(name => /^monitor-.*\.db$/.test(name))
    .map(name => ({ name, file: path.join(dir, name), mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}

function pruneBackups(dataDir, keep) {
  const limit = Number(keep);
  if (!Number.isInteger(limit) || limit < 1) return;
  for (const item of listBackups(dataDir).slice(limit)) fs.rmSync(item.file, { force: true });
}

export function backupDatabase(db, dataDir, { keep = 14, force = false, now = new Date() } = {}) {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, 0o700);
  const day = shanghaiDate(now);
  const today = listBackups(dataDir).find(item => item.name.startsWith(`monitor-${day}`));
  if (!force && today) return { skipped: true, file: today.file, day };
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const pick = (type) => parts.find(item => item.type === type).value;
  const stamp = `${pick('year')}-${pick('month')}-${pick('day')}T${pick('hour')}${pick('minute')}${pick('second')}`;
  const file = path.join(dir, `monitor-${stamp}.db`);
  db.exec(`VACUUM INTO ${quote(file)}`);
  fs.chmodSync(file, 0o600);
  pruneBackups(dataDir, keep);
  return { skipped: false, file, day };
}

function serverRunning(dataDir) {
  const pidFile = path.join(dataDir, 'server.pid');
  if (!fs.existsSync(pidFile)) return false;
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

export function restoreDatabase(dataDir, source) {
  if (!source || !fs.existsSync(source)) throw new Error('找不到要恢复的备份');
  if (serverRunning(dataDir)) throw new Error('服务还在运行。先执行 node cli.mjs stop，再恢复');
  const target = path.join(dataDir, 'monitor.db');
  fs.mkdirSync(dataDir, { recursive: true });
  const temporary = `${target}.restore`;
  fs.copyFileSync(source, temporary);
  fs.rmSync(`${target}-wal`, { force: true });
  fs.rmSync(`${target}-shm`, { force: true });
  fs.renameSync(temporary, target);
  fs.chmodSync(target, 0o600);
  return target;
}
