// 快速隧道：从 cloudflared 日志里解析 trycloudflare 地址，写入数据目录。命名隧道的参数留着，第①步不调用。
import fs from 'node:fs';
import path from 'node:path';

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

export function quickTunnelArgs(port) {
  return ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate', '--protocol', 'http2'];
}

// 日后升级命名隧道时用。ensure-server 不会调用。
export function namedTunnelArgs(port, name) {
  if (!name) throw new Error('命名隧道还没启用');
  return ['tunnel', '--no-autoupdate', '--protocol', 'http2', 'run', '--url', `http://127.0.0.1:${port}`, name];
}

export function parseQuickTunnelUrl(text) {
  const matches = String(text || '').match(new RegExp(QUICK_URL.source, 'g'));
  return matches ? matches[matches.length - 1] : null;
}

export function readTunnel(dataDir) {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'tunnel.json'), 'utf8');
    if (raw.length > 4000) return { base: '', at: '', hostname: '' };
    const parsed = JSON.parse(raw);
    const url = new URL(String(parsed.base || ''));
    if (url.protocol !== 'https:' || !url.hostname) return { base: '', at: '', hostname: '' };
    return { base: url.origin, at: typeof parsed.at === 'string' ? parsed.at : '', hostname: url.hostname };
  } catch {
    return { base: '', at: '', hostname: '' };
  }
}

export function writeTunnelFiles(dataDir, { base, key, at = new Date().toISOString(), mode = 'quick' }) {
  const parsed = new URL(base);
  if (parsed.protocol !== 'https:') throw new Error('隧道地址须为 https');
  const origin = parsed.origin;
  const tunnelPath = path.join(dataDir, 'tunnel.json');
  const publicPath = path.join(dataDir, 'public-url.txt');
  let previous = '';
  try { previous = readTunnel(dataDir).base; } catch { previous = ''; }
  const full = `${origin}/?key=${encodeURIComponent(key)}`;
  fs.writeFileSync(tunnelPath, `${JSON.stringify({ base: origin, at, mode }, null, 2)}\n`, { mode: 0o600 });
  fs.writeFileSync(publicPath, `${full}\n`, { mode: 0o600 });
  fs.chmodSync(tunnelPath, 0o600);
  fs.chmodSync(publicPath, 0o600);
  return { changed: previous !== origin, full, base: origin, at, mode, tunnelPath, publicPath };
}
