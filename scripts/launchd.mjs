// macOS launchd 守护与定时抓数管理（仅本机 macOS 使用）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSafeDataDir, ensureLayout, resolveConfig } from '../lib/config.mjs';
import { SERVER_LABEL, SYNC_LABEL, serverPlist, syncPlist } from '../lib/plist.mjs';
import { readSyncSchedule } from '../lib/plan.mjs';
import { stopServer } from '../cli.mjs';

export { serverPlist, syncPlist };

function launchctl(args) {
  try {
    execFileSync('/bin/launchctl', args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitPidExit(pidFile, timeoutMs = 3000) {
  let pid = 0;
  try { pid = Number(fs.readFileSync(pidFile, 'utf8')); } catch { return; }
  if (!Number.isInteger(pid) || pid <= 0) return;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { process.kill(pid, 0); }
    catch { return; }
    sleepMs(100);
  }
}

function bootstrapWithRetry(uid, plistFile) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (launchctl(['bootstrap', `gui/${uid}`, plistFile])) return true;
    sleepMs(300);
  }
  return false;
}

export function installLaunchd() {
  if (process.platform !== 'darwin') throw new Error('launchd 仅支持 macOS');
  const cfg = resolveConfig();
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const uid = process.getuid();
  const serverFile = path.join(agentsDir, `${SERVER_LABEL}.plist`);
  const syncFile = path.join(agentsDir, `${SYNC_LABEL}.plist`);

  launchctl(['bootout', `gui/${uid}/${SERVER_LABEL}`]);
  launchctl(['bootout', `gui/${uid}/${SYNC_LABEL}`]);
  stopServer(cfg.dataDir);
  waitPidExit(path.join(cfg.dataDir, 'server.pid'), 3000);

  const sched = readSyncSchedule(cfg.dataDir);
  fs.writeFileSync(serverFile, serverPlist(cfg), { mode: 0o644 });
  fs.writeFileSync(syncFile, syncPlist(cfg, sched), { mode: 0o644 });

  if (!bootstrapWithRetry(uid, serverFile)) throw new Error(`加载 ${SERVER_LABEL} 失败`);
  if (!bootstrapWithRetry(uid, syncFile)) throw new Error(`加载 ${SYNC_LABEL} 失败`);

  console.log(`已安装并启动常驻服务：${serverFile}`);
  console.log(`已安装定时抓取任务（矩阵 ${sched.matrix.join(' / ')}，对标 ${sched.benchmark.join(' / ') || '无'}）：${syncFile}`);
}

export function uninstallLaunchd() {
  if (process.platform !== 'darwin') throw new Error('launchd 仅支持 macOS');
  const agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  const uid = process.getuid();
  for (const label of [SERVER_LABEL, SYNC_LABEL]) {
    launchctl(['bootout', `gui/${uid}/${label}`]);
    fs.rmSync(path.join(agentsDir, `${label}.plist`), { force: true });
  }
  console.log('已卸载 launchd 常驻服务和定时抓取任务。');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const action = process.argv[2];
  try {
    if (action === 'install') installLaunchd();
    else if (action === 'uninstall') uninstallLaunchd();
    else {
      console.error('用法：node scripts/launchd.mjs install | uninstall');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
