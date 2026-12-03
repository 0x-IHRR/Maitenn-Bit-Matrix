// macOS launchd 守护与定时抓数管理（仅本机 macOS 使用）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSafeDataDir, ensureLayout, resolveConfig } from '../lib/config.mjs';
import { stopServer } from '../cli.mjs';

const SERVER_LABEL = 'com.x-matrix-monitor.server';
const SYNC_LABEL = 'com.x-matrix-monitor.sync';

function xmlEsc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function envBlock(cfg) {
  const pathParts = [
    path.dirname(process.execPath),
    path.dirname(cfg.twitterBin),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].filter(Boolean);
  const env = {
    HOME: os.homedir(),
    PATH: [...new Set(pathParts)].join(':'),
    XM_DATA_DIR: cfg.dataDir,
    XM_PORT: String(cfg.port),
    XM_TWITTER_BIN: cfg.twitterBin,
  };
  return Object.entries(env)
    .map(([key, val]) => `    <key>${xmlEsc(key)}</key>\n    <string>${xmlEsc(val)}</string>`)
    .join('\n');
}

export function serverPlist(cfg) {
  const log = path.join(cfg.dataDir, 'launchd-server.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVER_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEsc(process.execPath)}</string>
    <string>${xmlEsc(path.join(cfg.appRoot, 'server.mjs'))}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEsc(cfg.appRoot)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envBlock(cfg)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEsc(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEsc(log)}</string>
</dict>
</plist>
`;
}

export function syncPlist(cfg) {
  const log = path.join(cfg.dataDir, 'launchd-sync.log');
  const slots = [
    [9, 35],
    [10, 5],
    [21, 35],
  ].map(([hour, minute]) => `    <dict>
      <key>Hour</key>
      <integer>${hour}</integer>
      <key>Minute</key>
      <integer>${minute}</integer>
    </dict>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SYNC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEsc(process.execPath)}</string>
    <string>${xmlEsc(path.join(cfg.appRoot, 'cli.mjs'))}</string>
    <string>sync</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEsc(cfg.appRoot)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envBlock(cfg)}
  </dict>
  <key>StartCalendarInterval</key>
  <array>
${slots}
  </array>
  <key>StandardOutPath</key>
  <string>${xmlEsc(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEsc(log)}</string>
</dict>
</plist>
`;
}

function launchctl(args) {
  try {
    execFileSync('/bin/launchctl', args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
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

  fs.writeFileSync(serverFile, serverPlist(cfg), { mode: 0o644 });
  fs.writeFileSync(syncFile, syncPlist(cfg), { mode: 0o644 });

  if (!launchctl(['bootstrap', `gui/${uid}`, serverFile])) throw new Error(`加载 ${SERVER_LABEL} 失败`);
  if (!launchctl(['bootstrap', `gui/${uid}`, syncFile])) throw new Error(`加载 ${SYNC_LABEL} 失败`);

  console.log(`已安装并启动常驻服务：${serverFile}`);
  console.log(`已安装定时抓取任务（每天 09:35 / 10:05 / 21:35）：${syncFile}`);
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
