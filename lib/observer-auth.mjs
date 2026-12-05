// 本机一键拉起独立临时 Chrome 登录 X 并通过 CDP 只读抓取 auth_token / ct0，完成后立即销毁临时目录。
// 严格只读：绝不向 X 发起任何写操作；绝不在状态/日志中回显明文 Cookie。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { upsertObserver } from './observer-pool.mjs';

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 1500;
const VALID_PROXY_RE = /^(https?|socks5h?):\/\/[^\s"'<>]+$/i;

const CHROME_CANDIDATES = [
  process.env.XM_CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export function detectLocalChrome() {
  for (const bin of CHROME_CANDIDATES) {
    try {
      if (fs.existsSync(bin) && fs.statSync(bin).isFile()) return bin;
    } catch { /* 继续尝试下一个候选路径 */ }
  }
  return '';
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function isAllowedXDomain(rawDomain = '') {
  const d = String(rawDomain || '').trim().toLowerCase();
  return d === 'x.com' || d.endsWith('.x.com') || d === 'twitter.com' || d.endsWith('.twitter.com');
}

export function extractXCookies(cookies = []) {
  if (!Array.isArray(cookies)) return null;
  let authToken = '';
  let ct0 = '';
  for (const c of cookies) {
    if (!isAllowedXDomain(c?.domain)) continue;
    const name = String(c?.name || '').trim();
    const val = String(c?.value || '').trim();
    if (!val) continue;
    if (name === 'auth_token') authToken = val;
    else if (name === 'ct0') ct0 = val;
  }
  if (authToken && ct0) return { authToken, ct0 };
  return null;
}

async function readCookiesViaCdp(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) return null;
  const info = await res.json();
  const wsUrl = info?.webSocketDebuggerUrl;
  if (!wsUrl || typeof WebSocket !== 'function') return null;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* ignore */ }
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 2500);
    const ws = new WebSocket(wsUrl);
    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
      } catch {
        clearTimeout(timer);
        finish(null);
      }
    });
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || ''));
        if (msg.id === 1) {
          clearTimeout(timer);
          const list = msg?.result?.cookies || [];
          finish(extractXCookies(list));
        }
      } catch {
        clearTimeout(timer);
        finish(null);
      }
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      finish(null);
    });
    ws.addEventListener('close', () => {
      clearTimeout(timer);
      finish(null);
    });
  });
}

function isProcessAlive(proc) {
  return Boolean(proc && proc.exitCode === null && proc.signalCode === null);
}

function safeRmDir(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

export function createObserverLoginController({ detectChrome = detectLocalChrome, spawnImpl = spawn, pollCookies = readCookiesViaCdp } = {}) {
  let active = null;
  let status = {
    state: 'idle',
    label: '',
    message: '',
    startedAt: null,
    finishedAt: null,
  };

  function cleanupActive({ forceSync = false } = {}) {
    if (!active) return;
    const cur = active;
    active = null;
    if (cur.pollTimer) clearInterval(cur.pollTimer);
    if (cur.timeoutTimer) clearTimeout(cur.timeoutTimer);

    const removeDir = () => safeRmDir(cur.tmpDir);

    if (forceSync) {
      if (isProcessAlive(cur.proc)) {
        try { cur.proc.kill('SIGKILL'); } catch { /* ignore */ }
      }
      removeDir();
      return;
    }

    if (isProcessAlive(cur.proc)) {
      cur.proc.once?.('exit', removeDir);
      try { cur.proc.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => {
        if (isProcessAlive(cur.proc)) {
          try { cur.proc.kill('SIGKILL'); } catch { /* ignore */ }
        }
        removeDir();
      }, 600).unref();
    } else {
      removeDir();
    }
  }

  function getState() {
    return {
      supported: Boolean(detectChrome()),
      ...status,
    };
  }

  function cancel(opts = {}) {
    if (!active) {
      status = { state: 'idle', label: '', message: '', startedAt: null, finishedAt: null };
      return getState();
    }
    status = {
      state: 'cancelled',
      label: status.label,
      message: '已取消浏览器登录并关闭临时窗口',
      startedAt: status.startedAt,
      finishedAt: new Date().toISOString(),
    };
    cleanupActive(opts);
    return getState();
  }

  async function start({ dataDir, label = '', proxy = '', onCaptured = null } = {}) {
    const chromeBin = detectChrome();
    if (!chromeBin) {
      throw new Error('当前环境未检测到本机桌面 Chrome，请使用右侧「?」分步指引手动粘贴 auth_token 与 ct0');
    }
    if (active) {
      return getState();
    }
    const cleanLabel = String(label || '').trim().slice(0, 40) || `观察号 ${new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })}`;
    const cleanProxy = String(proxy || '').trim();
    if (cleanProxy && !VALID_PROXY_RE.test(cleanProxy)) {
      throw new Error('独立代理格式无效，示例：http://127.0.0.1:7890 或 socks5://127.0.0.1:1080');
    }

    const port = await findFreePort();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-obs-login-'));

    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${tmpDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1040,780',
      ...(cleanProxy ? [`--proxy-server=${cleanProxy}`] : []),
      'https://x.com/i/flow/login',
    ];

    const proc = spawnImpl(chromeBin, args, { stdio: 'ignore', detached: false });
    const startedAt = new Date().toISOString();
    status = {
      state: 'waiting',
      label: cleanLabel,
      message: '已打开独立临时浏览器窗口，请在新窗口里完成 X 登录（登录成功后自动保存并关闭窗口）',
      startedAt,
      finishedAt: null,
    };

    let polling = false;
    const pollTimer = setInterval(async () => {
      if (!active || polling) return;
      polling = true;
      let pair = null;
      try {
        pair = await pollCookies(port);
      } catch {
        // 浏览器刚启动尚未就绪时静默重试
      }
      if (pair && pair.authToken && pair.ct0 && active) {
        try {
          upsertObserver(dataDir, {
            label: cleanLabel,
            authToken: pair.authToken,
            ct0: pair.ct0,
            proxy: cleanProxy,
            enabled: true,
          });
          status = {
            state: 'captured',
            label: cleanLabel,
            message: `已自动获取「${cleanLabel}」的只读登录凭证并安全保存，临时窗口已关闭`,
            startedAt,
            finishedAt: new Date().toISOString(),
          };
          cleanupActive();
          if (typeof onCaptured === 'function') onCaptured();
        } catch (saveErr) {
          status = {
            state: 'error',
            label: cleanLabel,
            message: `登录成功但保存观察号失败：${String(saveErr?.message || '未知错误').slice(0, 120)}`,
            startedAt,
            finishedAt: new Date().toISOString(),
          };
          cleanupActive();
        }
      }
      polling = false;
    }, POLL_INTERVAL_MS);
    pollTimer.unref();

    const timeoutTimer = setTimeout(() => {
      if (!active) return;
      status = {
        state: 'timeout',
        label: cleanLabel,
        message: '等待登录超时（5 分钟），已自动关闭临时窗口，请重试',
        startedAt,
        finishedAt: new Date().toISOString(),
      };
      cleanupActive();
    }, LOGIN_TIMEOUT_MS);
    timeoutTimer.unref();

    active = { proc, tmpDir, port, pollTimer, timeoutTimer };

    proc.once?.('exit', () => {
      if (!active || active.proc !== proc) return;
      status = {
        state: 'cancelled',
        label: cleanLabel,
        message: '临时浏览器窗口已关闭，尚未检测到登录完成',
        startedAt,
        finishedAt: new Date().toISOString(),
      };
      cleanupActive();
    });

    proc.once?.('error', (err) => {
      if (!active || active.proc !== proc) return;
      status = {
        state: 'error',
        label: cleanLabel,
        message: `启动本机浏览器失败：${err?.message || '未知错误'}`,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
      cleanupActive();
    });

    return getState();
  }

  return { getState, start, cancel };
}
