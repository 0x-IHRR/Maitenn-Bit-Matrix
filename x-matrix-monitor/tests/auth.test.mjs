import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from '../server.mjs';

function raw(port, reqPath, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function withServer(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-auth-'));
  const started = await startServer({ dataDir, port: 0 });
  try { await fn(started); }
  finally {
    await new Promise((resolve) => started.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('不带密钥或密钥不对时一律拒绝', async () => {
  await withServer(async ({ port, key }) => {
    const host = `127.0.0.1:${port}`;
    const bare = await raw(port, '/', { host });
    assert.equal(bare.status, 401);
    assert.match(bare.body, /需要访问口令/);
    assert.doesNotMatch(bare.body, /这个页面不公开/);
    assert.doesNotMatch(bare.body, /\?key=/);
    assert.match(String(bare.headers['x-robots-tag']), /noindex/);
    assert.equal(bare.body.includes(key), false);

    const api = await raw(port, '/api/status', { host });
    assert.equal(api.status, 401);
    assert.equal(JSON.parse(api.body).error, '需要访问口令');

    const asset = await raw(port, '/static/mt.css', { host });
    assert.equal(asset.status, 401);

    const wrong = await raw(port, '/?key=not-the-key', { host });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers['set-cookie'], undefined);

    const shortKey = await raw(port, '/?key=abc', { host });
    assert.equal(shortKey.status, 401);

    const posted = await raw(port, '/api/status', { host }, 'POST');
    assert.equal(posted.status, 401);
  });
});

test('带对的密钥会下发 cookie，之后才能打开空页面', async () => {
  await withServer(async ({ port, key, server }) => {
    assert.equal(server.address().address, '127.0.0.1');
    const host = `127.0.0.1:${port}`;
    const opened = await raw(port, `/?key=${encodeURIComponent(key)}`, { host });
    assert.equal(opened.status, 302);
    assert.equal(opened.headers.location, '/');
    assert.equal(String(opened.headers.location).includes(key), false);
    const cookie = [].concat(opened.headers['set-cookie'] || []).join('\n');
    assert.match(cookie, new RegExp(`xm_key=${key}`));
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\//);
    assert.doesNotMatch(cookie, /Secure/);

    const page = await raw(port, '/', { host, cookie: `xm_key=${key}` });
    assert.equal(page.status, 200);
    assert.match(page.body, /X 矩阵数据监控/);
    assert.equal(page.body.includes(key), false);
    assert.match(String(page.headers['x-robots-tag']), /noindex/);

    const status = await raw(port, '/api/status', { host, cookie: `xm_key=${key}`, origin: `http://127.0.0.1:${port}` });
    assert.equal(status.status, 200);
    const body = JSON.parse(status.body);
    assert.equal(body.empty, true);
    assert.deepEqual(body.matrix, []);
    assert.deepEqual(body.watchlist, []);
    assert.deepEqual(body.unavailable, ['主页访问', '链接点击']);
    assert.equal(JSON.stringify(body).includes(key), false);

    const script = await raw(port, '/static/editorial.js', { host, cookie: `xm_key=${key}` });
    assert.equal(script.status, 200);
    assert.match(script.body, /还没有观察账号/);
    assert.doesNotMatch(script.body, /不会用 0/);
    assert.doesNotMatch(script.body, /只读已有快照/);
    assert.doesNotMatch(script.body, /采样还不够/);

    const write = await raw(port, '/api/status', { host, cookie: `xm_key=${key}` }, 'POST');
    assert.equal(write.status, 405);
  });
});

test('错误的主机名和跨站来源会被拒绝', async () => {
  await withServer(async ({ port, key, dataDir }) => {
    const host = `127.0.0.1:${port}`;
    const cross = await raw(port, '/', { host, 'sec-fetch-site': 'cross-site', cookie: `xm_key=${key}` });
    assert.equal(cross.status, 403);
    const evilHost = await raw(port, '/', { host: 'evil.example', cookie: `xm_key=${key}` });
    assert.equal(evilHost.status, 403);
    const evilOrigin = await raw(port, '/api/status', { host, origin: 'https://evil.example', cookie: `xm_key=${key}` });
    assert.equal(evilOrigin.status, 403);

    fs.writeFileSync(path.join(dataDir, 'tunnel.json'), `${JSON.stringify({ base: 'https://spine-test-9a13.trycloudflare.com', at: '2026-11-30T00:00:00.000Z', mode: 'quick' })}\n`);
    const tunnelBare = await raw(port, '/api/status', { host: 'spine-test-9a13.trycloudflare.com' });
    assert.equal(tunnelBare.status, 401);
    const tunnelOk = await raw(port, '/api/status', { host: 'spine-test-9a13.trycloudflare.com', cookie: `xm_key=${key}`, origin: 'https://spine-test-9a13.trycloudflare.com' });
    assert.equal(tunnelOk.status, 200);
    assert.match([].concat(tunnelOk.headers['set-cookie'] || []).join(''), /^$/);
    const otherTunnel = await raw(port, '/', { host: 'other-name.trycloudflare.com', cookie: `xm_key=${key}` });
    assert.equal(otherTunnel.status, 403);
    const secured = await raw(port, `/?key=${encodeURIComponent(key)}`, { host: 'spine-test-9a13.trycloudflare.com' });
    assert.match([].concat(secured.headers['set-cookie'] || []).join('\n'), /Secure/);
  });
});

test('密钥文件权限是 600，重启后沿用同一把', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-key-'));
  const first = await startServer({ dataDir, port: 0 });
  try {
    assert.equal(fs.statSync(path.join(dataDir, 'access.key')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700);
    assert.equal(fs.existsSync(path.join(dataDir, 'monitor.db')), true);
    assert.equal(first.key.length >= 32, true);
  } finally {
    await new Promise((resolve) => first.server.close(resolve));
  }
  const second = await startServer({ dataDir, port: 0 });
  try { assert.equal(second.key, first.key); }
  finally {
    await new Promise((resolve) => second.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
