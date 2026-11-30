// 配置只决定数据目录、端口和 cloudflared 的路径。密钥不进配置文件。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DATA_DIR = '/workspace/x-matrix-monitor-data';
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

export function resolveConfig({ dataDir, port, configPath } = {}) {
  const file = readConfigFile(configPath);
  const chosenDir = dataDir || process.env.XM_DATA_DIR || file.dataDir || DEFAULT_DATA_DIR;
  const rawPort = port ?? (process.env.XM_PORT || file.web?.port || DEFAULT_PORT);
  const portNum = Number(rawPort);
  if (!Number.isInteger(portNum) || portNum < 0 || portNum > 65535) throw new Error('端口无效');
  const tunnelBin = process.env.XM_CLOUDFLARED || file.tunnel?.bin || 'cloudflared';
  return {
    appRoot: APP_ROOT,
    dataDir: path.resolve(String(chosenDir)),
    host: '127.0.0.1',
    port: portNum,
    tunnelBin: String(tunnelBin),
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

// 数据目录可以在仓库外，也可以在本目录里。不能写到仓库里的其他位置（例如麦田自己的 data/）。
export function assertSafeDataDir(dataDir, appRoot = APP_ROOT) {
  const target = realpathExisting(dataDir);
  const app = fs.realpathSync(appRoot);
  const repo = fs.realpathSync(path.resolve(appRoot, '..'));
  const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
  if (inside(target, repo) && !inside(target, app)) {
    throw new Error(`数据目录 ${path.resolve(dataDir)} 会写到本仓库里、x-matrix-monitor/ 之外。请设置 XM_DATA_DIR。云端电脑上若 /workspace 不是本仓库，可以用默认的 ${DEFAULT_DATA_DIR}。`);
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
