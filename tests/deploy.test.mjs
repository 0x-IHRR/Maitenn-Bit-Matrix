import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fetchAuthed } from '../lib/client.mjs';

const root = path.resolve(import.meta.dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'cli.mjs'), ...args], { cwd: root, env });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

test('ensure-server 能拉起本机页面；假隧道只写文件，输出不含密钥', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-deploy-'));
  const bin = path.join(dataDir, 'fake-cloudflared.mjs');
  fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeSync(1, 'registered https://spine-test-9a13.trycloudflare.com\\n');
setInterval(() => {}, 1000);
`);
  fs.chmodSync(bin, 0o755);
  const port = await freePort();
  const env = { ...process.env, XM_DATA_DIR: dataDir, XM_PORT: String(port), XM_CLOUDFLARED: bin };
  try {
    const started = await run(['ensure-server'], env);
    assert.equal(started.code, 0, started.out);
    const key = fs.readFileSync(path.join(dataDir, 'access.key'), 'utf8').trim();
    assert.equal(started.out.includes(key), false);
    assert.match(started.out, /私下分享给授权成员/);
    const health = await fetchAuthed(`http://127.0.0.1:${port}/api/health`, key);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).product, 'x-matrix-monitor');
    const again = await run(['ensure-server'], env);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /隧道还在/);
    assert.equal(fs.readFileSync(path.join(dataDir, 'access.key'), 'utf8').trim(), key);
  } finally {
    await run(['stop'], env);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('没有 cloudflared 时页面仍然起来，命令以失败结束', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-notunnel-'));
  const port = await freePort();
  const env = { ...process.env, XM_DATA_DIR: dataDir, XM_PORT: String(port), XM_CLOUDFLARED: path.join(dataDir, 'missing-cloudflared') };
  try {
    const started = await run(['ensure-server'], env);
    assert.equal(started.code, 1, started.out);
    assert.match(started.out, /没有找到 cloudflared/);
    const key = fs.readFileSync(path.join(dataDir, 'access.key'), 'utf8').trim();
    assert.equal(started.out.includes(key), false);
    const health = await fetchAuthed(`http://127.0.0.1:${port}/api/health`, key);
    assert.equal(health.status, 200);
    const local = await run(['ensure-server', '--no-tunnel'], { ...process.env, XM_DATA_DIR: dataDir, XM_PORT: String(port) });
    assert.equal(local.code, 0, local.out);
    assert.match(local.out, /未启动隧道/);
  } finally {
    await run(['stop'], env);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
