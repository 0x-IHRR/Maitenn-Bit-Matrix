// macOS 后台守护与定时抓数 plist 模板生成（纯函数，无副作用）。
import os from 'node:os';
import path from 'node:path';

export const SERVER_LABEL = 'com.x-matrix-monitor.server';
export const SYNC_LABEL = 'com.x-matrix-monitor.sync';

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
    TZ: 'Asia/Shanghai',
    PATH: [...new Set(pathParts)].join(':'),
    XM_DATA_DIR: cfg.dataDir,
    XM_PORT: String(cfg.port),
    XM_TWITTER_BIN: cfg.twitterBin,
  };
  if (process.env.XM_TG_BOT_TOKEN) env.XM_TG_BOT_TOKEN = process.env.XM_TG_BOT_TOKEN;
  if (process.env.XM_TG_CHAT_ID) env.XM_TG_CHAT_ID = process.env.XM_TG_CHAT_ID;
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

function calendarTriggers(schedule) {
  const raw = [
    ...(schedule?.matrix || ['09:30', '21:30']),
    ...(schedule?.benchmark || ['10:00']),
    ...(schedule?.team || []),
  ];
  const seen = new Set();
  const pairs = [];
  for (const label of raw) {
    const [h, m] = String(label || '').split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) continue;
    // 在档位开启后顺延 5 分钟触发 launchd，确保到达 dueWork 判定窗口
    const total = (h * 60 + m + 5) % 1440;
    if (seen.has(total)) continue;
    seen.add(total);
    pairs.push([Math.floor(total / 60), total % 60]);
  }
  pairs.sort((a, b) => (a[0] * 60 + a[1]) - (b[0] * 60 + b[1]));
  return pairs.length ? pairs : [[9, 35], [10, 5], [21, 35]];
}

export function syncPlist(cfg, schedule = null) {
  const log = path.join(cfg.dataDir, 'launchd-sync.log');
  const slots = calendarTriggers(schedule).map(([hour, minute]) => `    <dict>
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
