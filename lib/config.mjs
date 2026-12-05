// 配置只决定数据目录、端口和 cloudflared 的路径。密钥不进配置文件。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DATA_DIR = path.join(os.homedir(), 'x-matrix-monitor-data');
export const DEFAULT_PORT = 8791;

function backupKeep(value) {
  if (value == null || value === '') return 14;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 365) throw new Error('备份保留份数要在 1 到 365 之间');
  return number;
}

function readConfigFile(configPath) {
  const candidate = configPath || process.env.XM_CONFIG || path.join(APP_ROOT, 'config.json');
  if (!candidate || !fs.existsSync(candidate)) return {};
  const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('配置文件须为 JSON 对象');
  return parsed;
}

function expandHome(value) {
  const raw = String(value);
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(os.homedir(), raw.slice(2));
  return raw;
}

export function resolveConfig({ dataDir, port, configPath } = {}) {
  const file = readConfigFile(configPath);
  const chosenDir = dataDir || process.env.XM_DATA_DIR || file.dataDir || DEFAULT_DATA_DIR;
  const rawPort = port ?? (process.env.XM_PORT || file.web?.port || DEFAULT_PORT);
  const portNum = Number(rawPort);
  if (!Number.isInteger(portNum) || portNum < 0 || portNum > 65535) throw new Error('端口无效');
  const rawHost = String(process.env.XM_HOST || file.web?.host || '127.0.0.1').trim() || '127.0.0.1';
  const rawAllowed = process.env.XM_ALLOWED_HOSTS ?? file.web?.allowedHosts ?? '';
  const allowedHosts = (Array.isArray(rawAllowed) ? rawAllowed : String(rawAllowed).split(/[,;\s]+/))
    .map(item => String(item || '').trim().toLowerCase())
    .filter(Boolean);
  const tunnelBin = process.env.XM_CLOUDFLARED || file.tunnel?.bin || 'cloudflared';
  const defaultTwitter = path.join(os.homedir(), '.local', 'bin', 'twitter');
  const twitterBin = process.env.XM_TWITTER_BIN || file.twitter?.bin || (fs.existsSync(defaultTwitter) ? defaultTwitter : 'twitter');
  return {
    appRoot: APP_ROOT,
    dataDir: path.resolve(expandHome(chosenDir)),
    host: rawHost,
    allowedHosts,
    port: portNum,
    tunnelBin: String(tunnelBin),
    twitterBin: expandHome(twitterBin),
    dramaSheet: String(process.env.XM_DRAMA_SHEET || file.dramaSheet || ''),
    backupKeep: backupKeep(process.env.XM_BACKUP_KEEP ?? file.backupKeep),
  };
}

function realpathExisting(target) {
  const resolved = path.resolve(target);
  const missing = [];
  let cursor = resolved;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) return resolved;
    missing.push(path.basename(cursor));
    cursor = parent;
  }
  return path.join(fs.realpathSync(cursor), ...missing.reverse());
}

// 数据目录须位于仓库外，或位于已被 .gitignore 隔离的 data/ 子目录内；禁止直接写进仓库根或其他源码目录。
export function assertSafeDataDir(dataDir, appRoot = APP_ROOT) {
  const target = realpathExisting(expandHome(dataDir));
  const app = fs.realpathSync(appRoot);
  const localData = path.join(app, 'data');
  const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
  if (inside(target, app) && !inside(target, localData)) {
    throw new Error(`数据目录 ${path.resolve(dataDir)} 落在本仓库源码目录内，会污染 git 仓库。请放到仓库外（默认 ${DEFAULT_DATA_DIR} 或设置 XM_DATA_DIR），或放到本仓库的 data/ 下。`);
  }
}

export function ensureLayout(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.chmodSync(dataDir, 0o700);
  for (const name of ['raw', 'inbox-b', 'backups', 'plans', 'feeds']) {
    const dir = path.join(dataDir, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o700);
  }
}
