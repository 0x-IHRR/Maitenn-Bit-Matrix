// ensure-server：本机没在听就拉起页面；需要时再拉快速隧道。不打印密钥。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSafeDataDir, ensureLayout, resolveConfig } from './lib/config.mjs';
import { ensureAccessKey } from './lib/auth.mjs';
import { fetchAuthed } from './lib/client.mjs';
import { parseQuickTunnelUrl, quickTunnelArgs, readTunnel, writeTunnelFiles } from './lib/tunnel.mjs';

function commandOf(pid) {
  try { return fs.readFileSync(`/proc/${pid}/cmdline`).toString('utf8').replaceAll('\0', ' '); }
  catch { return ''; }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

function readPid(file) {
  try { return Number(fs.readFileSync(file, 'utf8')); }
  catch { return 0; }
}

function stopPid(file, marker) {
  const pid = readPid(file);
  if (!alive(pid)) {
    fs.rmSync(file, { force: true });
    return false;
  }
  if (!commandOf(pid).includes(marker)) return false;
  process.kill(pid, 'SIGTERM');
  return true;
}

async function probe(port, key) {
  try {
    const response = await fetchAuthed(`http://127.0.0.1:${port}/api/health`, key);
    if (response.status !== 200) return 'foreign';
    const body = await response.json();
    return body?.product === 'x-matrix-monitor' ? 'ours' : 'foreign';
  } catch {
    return 'down';
  }
}

function acquire(dataDir) {
  const file = path.join(dataDir, 'ensure.lock');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid));
      return () => { fs.closeSync(fd); fs.rmSync(file, { force: true }); };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const old = readPid(file);
      if (alive(old)) throw new Error('ensure-server 正在跑，请稍后再试');
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error('ensure-server 的锁没有拿到');
}

async function waitFor(fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  return false;
}

function spawnServer(cfg) {
  const child = spawn(process.execPath, [path.join(cfg.appRoot, 'server.mjs')], {
    cwd: cfg.appRoot,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, XM_DATA_DIR: cfg.dataDir, XM_PORT: String(cfg.port) },
  });
  child.unref();
}

function readLog(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch { return ''; }
}

async function captureTunnel(cfg, key, logFile) {
  const url = parseQuickTunnelUrl(readLog(logFile));
  if (!url) return false;
  const written = writeTunnelFiles(cfg.dataDir, { base: url, key });
  if (written.changed) console.log(`隧道基址已更新。完整链接在 ${written.publicPath}。请私下发给方正，不要发到群里，也不要提交到仓库。`);
  else console.log('隧道基址未变。');
  return true;
}

async function ensureTunnel(cfg, key) {
  const pidFile = path.join(cfg.dataDir, 'tunnel.pid');
  const logFile = path.join(cfg.dataDir, 'cloudflared.log');
  const existing = readPid(pidFile);
  if (alive(existing) && commandOf(existing).includes(cfg.tunnelBin)) {
    const saved = readTunnel(cfg.dataDir);
    if (saved.base) {
      console.log('隧道还在，基址未改。');
      return;
    }
    const late = await waitFor(() => Promise.resolve(captureTunnel(cfg, key, logFile)), 20000);
    if (!late) {
      console.error('已有隧道进程，但没有解析到地址。');
      process.exitCode = 1;
    }
    return;
  }
  if (!commandExists(cfg.tunnelBin)) {
    console.error(`没有找到 cloudflared（${cfg.tunnelBin}）。页面已经在本机。装好单个二进制后再跑一次 ensure-server。`);
    process.exitCode = 1;
    return;
  }
  fs.writeFileSync(logFile, '', { mode: 0o600 });
  const logFd = fs.openSync(logFile, 'a', 0o600);
  const child = spawn(cfg.tunnelBin, quickTunnelArgs(cfg.port), {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
  fs.writeFileSync(pidFile, `${child.pid}\n`, { mode: 0o600 });
  const found = await waitFor(() => Promise.resolve(captureTunnel(cfg, key, logFile)), 20000);
  if (!found) {
    console.error('cloudflared 没有打出 trycloudflare 地址。页面仍在本机。日志在数据目录的 cloudflared.log。');
    process.exitCode = 1;
  }
}

function commandExists(bin) {
  if (bin.includes(path.sep)) return fs.existsSync(bin);
  const paths = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return paths.some(dir => fs.existsSync(path.join(dir, bin)));
}

export async function ensureServer({ tunnel = true, dataDir, port } = {}) {
  const cfg = resolveConfig({ dataDir, port });
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const release = acquire(cfg.dataDir);
  try {
    const key = ensureAccessKey(cfg.dataDir);
    const state = await probe(cfg.port, key);
    if (state === 'foreign') {
      console.error(`127.0.0.1:${cfg.port} 上已有别的程序，没有启动，也没有结束它。`);
      process.exitCode = 1;
      return;
    }
    if (state !== 'ours') {
      spawnServer(cfg);
      const up = await waitFor(async () => (await probe(cfg.port, key)) === 'ours', 8000);
      if (!up) {
        console.error('服务没有在时限内起来。');
        process.exitCode = 1;
        return;
      }
    }
    console.log(`本机页面：http://127.0.0.1:${cfg.port}/`);
    console.log(`密钥文件：${path.join(cfg.dataDir, 'access.key')}`);
    if (!tunnel) {
      console.log('未启动隧道。');
      return;
    }
    await ensureTunnel(cfg, key);
  } finally {
    release();
  }
}

export function stopServer(dataDir) {
  const cfg = resolveConfig({ dataDir });
  const serverStopped = stopPid(path.join(cfg.dataDir, 'server.pid'), 'server.mjs');
  const tunnelStopped = stopPid(path.join(cfg.dataDir, 'tunnel.pid'), cfg.tunnelBin);
  console.log(serverStopped || tunnelStopped ? '已发送停止信号。' : '没有在跑的服务或隧道。');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const [command] = process.argv.slice(2);
  const tunnel = !process.argv.includes('--no-tunnel');
  if (command === 'ensure-server') await ensureServer({ tunnel });
  else if (command === 'stop') stopServer();
  else {
    console.error('用法：node cli.mjs ensure-server [--no-tunnel] | node cli.mjs stop');
    process.exitCode = 2;
  }
}
