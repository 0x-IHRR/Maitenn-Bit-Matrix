// 多只读观察号轮询池（observers.json，权限 600）：支持 TWITTER_AUTH_TOKEN / TWITTER_CT0 / TWITTER_PROXY 轮询注入与 429 自动熔断冷却。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';

export const DEFAULT_COOLDOWN_MINUTES = 15;

export function observersPath(dataDir) {
  return path.join(dataDir, 'observers.json');
}

function maskToken(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}***`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function maskProxy(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  return s.replace(/:\/\/([^:@/\s]+):([^@/\s]+)@/, '://$1:***@');
}

function sanitizeObserverError(text, store = null) {
  let out = String(text || '');
  if (!out) return '';
  out = out
    .replace(/:\/\/([^:@/\s]+):([^@/\s]+)@/g, '://$1:***@')
    .replace(/(auth_token|ct0|TWITTER_AUTH_TOKEN|TWITTER_CT0|TWITTER_PROXY)\s*[:=]\s*[^\s"',;]+/gi, '$1=[REDACTED]');
  if (store?.observers) {
    for (const obs of store.observers) {
      if (obs.authToken) out = out.split(obs.authToken).join('[REDACTED]');
      if (obs.ct0) out = out.split(obs.ct0).join('[REDACTED]');
      if (obs.proxy) out = out.split(obs.proxy).join(maskProxy(obs.proxy));
    }
  }
  return out.slice(0, 180);
}

export function readObserverStore(dataDir) {
  if (!dataDir) return { observers: [], cursor: 0 };
  const file = observersPath(dataDir);
  if (!fs.existsSync(file)) return { observers: [], cursor: 0 };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const observers = Array.isArray(parsed?.observers) ? parsed.observers : [];
    const cursor = Number.isInteger(parsed?.cursor) && parsed.cursor >= 0 ? parsed.cursor : 0;
    return { observers, cursor };
  } catch {
    return { observers: [], cursor: 0 };
  }
}

export function writeObserverStore(dataDir, store) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = observersPath(dataDir);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const payload = {
    observers: Array.isArray(store.observers) ? store.observers : [],
    cursor: Number.isInteger(store.cursor) && store.cursor >= 0 ? store.cursor : 0,
  };
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch { /* 忽略非 POSIX 文件系统 */ }
  fs.renameSync(tmp, file);
  return payload;
}

export function collectObserverSecrets(dataDir) {
  const store = readObserverStore(dataDir);
  const secrets = [];
  for (const obs of store.observers) {
    if (obs.authToken) secrets.push(obs.authToken);
    if (obs.ct0) secrets.push(obs.ct0);
    if (obs.proxy) {
      const m = /:\/\/[^:@/\s]+:([^@/\s]+)@/.exec(obs.proxy);
      if (m?.[1]) secrets.push(m[1]);
    }
  }
  return secrets;
}

function effectiveState(obs, nowMs) {
  if (!obs.enabled) return { state: 'disabled', label: '已停用', cooldownSecondsLeft: 0 };
  if (obs.lastStatus === 'auth_expired') return { state: 'auth_expired', label: '会话过期', cooldownSecondsLeft: 0 };
  const untilMs = obs.cooldownUntil ? Date.parse(obs.cooldownUntil) : 0;
  if (Number.isFinite(untilMs) && untilMs > nowMs) {
    return { state: 'cooldown', label: '限流冷却中', cooldownSecondsLeft: Math.ceil((untilMs - nowMs) / 1000) };
  }
  return { state: 'ready', label: '可用', cooldownSecondsLeft: 0 };
}

// 脱敏公开视图：绝不返回明文 authToken / ct0 / 代理密码
export function listObserversPublic(dataDir, now = new Date()) {
  const store = readObserverStore(dataDir);
  const today = shanghaiDate(now);
  const nowMs = now.getTime();
  const items = store.observers.map(obs => {
    const st = effectiveState(obs, nowMs);
    return {
      id: obs.id,
      label: obs.label || obs.id,
      hasToken: Boolean(obs.authToken && obs.ct0),
      authTokenMask: maskToken(obs.authToken),
      ct0Mask: maskToken(obs.ct0),
      proxy: maskProxy(obs.proxy || ''),
      hasProxy: Boolean(obs.proxy),
      enabled: Boolean(obs.enabled),
      state: st.state,
      stateLabel: st.label,
      cooldownUntil: st.cooldownSecondsLeft > 0 ? obs.cooldownUntil : null,
      cooldownSecondsLeft: st.cooldownSecondsLeft,
      failCount: obs.failCount || 0,
      todayCalls: obs.todayDate === today ? (obs.todayCalls || 0) : 0,
      lastStatus: obs.lastStatus || 'idle',
      lastError: sanitizeObserverError(obs.lastError || '', store),
      lastUsedAt: obs.lastUsedAt || null,
      updatedAt: obs.updatedAt || null,
    };
  });
  const readyCount = items.filter(i => i.state === 'ready').length;
  return {
    mode: items.some(i => i.enabled) ? 'pool' : 'local_chrome',
    total: items.length,
    enabledCount: items.filter(i => i.enabled).length,
    readyCount,
    items,
  };
}

export function upsertObserver(dataDir, input = {}, now = new Date()) {
  const store = readObserverStore(dataDir);
  const nowIso = now.toISOString();
  const id = String(input.id || '').trim() || `obs_${crypto.randomBytes(4).toString('hex')}`;
  const existingIdx = store.observers.findIndex(item => item.id === id);
  const prev = existingIdx >= 0 ? store.observers[existingIdx] : null;

  const label = String(input.label ?? prev?.label ?? '').trim().slice(0, 40);
  if (!label) throw new Error('观察号名称不能为空');

  const authToken = String(input.authToken || '').trim() || prev?.authToken || '';
  const ct0 = String(input.ct0 || '').trim() || prev?.ct0 || '';
  if (!authToken || !ct0) throw new Error('必须提供完整的 auth_token 和 ct0');

  const proxy = input.proxy !== undefined ? String(input.proxy || '').trim().slice(0, 240) : (prev?.proxy || '');
  if (proxy && !/^(https?|socks5h?):\/\//i.test(proxy)) {
    throw new Error('代理地址格式不对（需以 http://、https:// 或 socks5:// 开头）');
  }

  const enabled = input.enabled === undefined ? (prev ? prev.enabled : true) : (input.enabled !== false && input.enabled !== 0);
  const tokenChanged = Boolean(prev && (authToken !== prev.authToken || ct0 !== prev.ct0));

  const next = {
    id,
    label,
    authToken,
    ct0,
    proxy,
    enabled,
    cooldownUntil: tokenChanged ? null : (prev?.cooldownUntil || null),
    failCount: tokenChanged ? 0 : (prev?.failCount || 0),
    todayDate: prev?.todayDate || shanghaiDate(now),
    todayCalls: prev?.todayCalls || 0,
    lastStatus: tokenChanged ? 'idle' : (prev?.lastStatus || 'idle'),
    lastError: tokenChanged ? '' : (prev?.lastError || ''),
    lastUsedAt: prev?.lastUsedAt || null,
    createdAt: prev?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  if (existingIdx >= 0) store.observers[existingIdx] = next;
  else store.observers.push(next);
  writeObserverStore(dataDir, store);
  return listObserversPublic(dataDir, now);
}

export function removeObserver(dataDir, id, now = new Date()) {
  const store = readObserverStore(dataDir);
  const before = store.observers.length;
  store.observers = store.observers.filter(item => item.id !== id);
  if (store.observers.length === before) throw new Error('找不到该观察号');
  writeObserverStore(dataDir, store);
  return listObserversPublic(dataDir, now);
}

export function resetObserverCooldown(dataDir, id, now = new Date()) {
  const store = readObserverStore(dataDir);
  const target = store.observers.find(item => item.id === id);
  if (!target) throw new Error('找不到该观察号');
  target.cooldownUntil = null;
  target.failCount = 0;
  target.lastStatus = 'idle';
  target.lastError = '';
  target.updatedAt = now.toISOString();
  writeObserverStore(dataDir, store);
  return listObserversPublic(dataDir, now);
}

export function classifyObserverError(text = '') {
  const msg = String(text || '');
  if (/\b429\b|rate[\s_-]*limit|too many requests|限流/i.test(msg)) return 'rate_limited';
  if (/\b401\b|authentication|not authenticated|login required|cookie.*(invalid|expired)|unauthorized|会话已过期|未登录/i.test(msg)) return 'auth_expired';
  return 'other';
}

export function observerEnvOf(obs) {
  const env = {
    TWITTER_AUTH_TOKEN: obs.authToken,
    TWITTER_CT0: obs.ct0,
  };
  if (obs.proxy) env.TWITTER_PROXY = obs.proxy;
  return env;
}

// 创建一次采集任务内的观察号轮询调度器（无启用观察号时返回 null，自动回退本机 Chrome 会话）
export function createObserverSelector(dataDir, { cooldownMinutes = DEFAULT_COOLDOWN_MINUTES, nowFn = () => new Date() } = {}) {
  if (!dataDir) return null;
  const initStore = readObserverStore(dataDir);
  if (!initStore.observers.some(obs => obs.enabled && obs.authToken && obs.ct0)) return null;

  let cursor = initStore.cursor || 0;

  function loadAndResetDay(now) {
    const store = readObserverStore(dataDir);
    const today = shanghaiDate(now);
    for (const obs of store.observers) {
      if (obs.todayDate !== today) {
        obs.todayDate = today;
        obs.todayCalls = 0;
      }
    }
    return store;
  }

  return {
    isActive: true,
    pick(excludeIds = new Set()) {
      const now = nowFn();
      const nowMs = now.getTime();
      const store = loadAndResetDay(now);
      const candidates = [];
      for (let i = 0; i < store.observers.length; i += 1) {
        const obs = store.observers[i];
        if (!obs.enabled || !obs.authToken || !obs.ct0) continue;
        if (excludeIds.has(obs.id)) continue;
        const st = effectiveState(obs, nowMs);
        if (st.state !== 'ready') continue;
        candidates.push({ obs, idx: i });
      }
      if (!candidates.length) return null;

      // 优先均衡当日调用量，其次按轮询游标推进，避免单一观察号过载
      const total = store.observers.length || 1;
      candidates.sort((a, b) => {
        const callDiff = (a.obs.todayCalls || 0) - (b.obs.todayCalls || 0);
        if (callDiff !== 0) return callDiff;
        const da = (a.idx - (cursor % total) + total) % total;
        const db = (b.idx - (cursor % total) + total) % total;
        return da - db;
      });

      const chosen = candidates[0];
      cursor = (chosen.idx + 1) % total;
      store.cursor = cursor;
      chosen.obs.lastUsedAt = now.toISOString();
      writeObserverStore(dataDir, store);
      return {
        id: chosen.obs.id,
        label: chosen.obs.label || chosen.obs.id,
        env: observerEnvOf(chosen.obs),
      };
    },

    reportSuccess(id) {
      const now = nowFn();
      const store = loadAndResetDay(now);
      const target = store.observers.find(o => o.id === id);
      if (!target) return;
      target.todayCalls = (target.todayCalls || 0) + 1;
      target.failCount = 0;
      target.cooldownUntil = null;
      target.lastStatus = 'ok';
      target.lastError = '';
      target.lastUsedAt = now.toISOString();
      target.updatedAt = now.toISOString();
      writeObserverStore(dataDir, store);
    },

    reportError(id, rawError = '') {
      const now = nowFn();
      const store = loadAndResetDay(now);
      const target = store.observers.find(o => o.id === id);
      const kind = classifyObserverError(rawError);
      if (!target) return { kind, shouldRetry: false };
      target.todayCalls = (target.todayCalls || 0) + 1;
      target.failCount = (target.failCount || 0) + 1;
      target.lastError = sanitizeObserverError(rawError, store);
      target.updatedAt = now.toISOString();

      if (kind === 'rate_limited') {
        target.cooldownUntil = new Date(now.getTime() + cooldownMinutes * 60 * 1000).toISOString();
        target.lastStatus = 'cooldown';
        writeObserverStore(dataDir, store);
        return { kind, shouldRetry: true };
      }
      if (kind === 'auth_expired') {
        target.lastStatus = 'auth_expired';
        target.cooldownUntil = null;
        writeObserverStore(dataDir, store);
        return { kind, shouldRetry: true };
      }
      writeObserverStore(dataDir, store);
      return { kind, shouldRetry: false };
    },
  };
}

// 测试单个观察号连通性（调用只读 `twitter status --json`）
export async function testObserver({ dataDir, id, twitterBin = 'twitter', runner, now = new Date() } = {}) {
  const initialStore = readObserverStore(dataDir);
  const initialTarget = initialStore.observers.find(o => o.id === id);
  if (!initialTarget) throw new Error('找不到该观察号');
  if (!runner) throw new Error('缺少测试执行器');

  const env = observerEnvOf(initialTarget);
  const label = initialTarget.label;
  const res = await runner(twitterBin, ['status', '--json'], { env });
  let parsed = null;
  try { parsed = JSON.parse(String(res.stdout || '').trim()); } catch { /* 忽略非 JSON */ }
  const authenticated = Boolean(parsed?.ok && parsed?.data?.authenticated);

  // await 之后重读最新 store，避免覆盖并发采集写入的游标与冷却状态
  const freshStore = readObserverStore(dataDir);
  const target = freshStore.observers.find(o => o.id === id);
  const rawErr = authenticated ? '' : String(parsed?.error?.message || res.stderr || res.stdout || '登录态无效');
  const safeErr = authenticated ? '' : sanitizeObserverError(rawErr, freshStore);
  if (target) {
    target.updatedAt = now.toISOString();
    if (authenticated) {
      target.lastStatus = 'ok';
      target.lastError = '';
      target.failCount = 0;
      target.cooldownUntil = null;
    } else {
      const kind = classifyObserverError(rawErr);
      if (kind === 'rate_limited') {
        target.lastStatus = 'cooldown';
        target.cooldownUntil = new Date(now.getTime() + DEFAULT_COOLDOWN_MINUTES * 60 * 1000).toISOString();
      } else if (kind === 'auth_expired') {
        target.lastStatus = 'auth_expired';
        target.cooldownUntil = null;
      } else {
        target.lastStatus = 'error';
      }
      target.lastError = safeErr;
    }
    writeObserverStore(dataDir, freshStore);
  }
  return {
    ok: authenticated,
    id,
    label,
    user: parsed?.data?.user || null,
    error: authenticated ? '' : safeErr,
    pool: listObserversPublic(dataDir, now),
  };
}
