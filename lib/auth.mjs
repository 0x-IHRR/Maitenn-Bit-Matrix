// 长随机密钥：第一次用 ?key= 打开，通过后下发 cookie。比较用恒定时间。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const COOKIE_NAME = 'xm_key';

export function ensureAccessKey(dataDir) {
  const file = path.join(dataDir, 'access.key');
  if (fs.existsSync(file)) {
    const key = fs.readFileSync(file, 'utf8').trim();
    if (key.length < 32) throw new Error('access.key 太短，拒绝启动');
    fs.chmodSync(file, 0o600);
    return key;
  }
  const key = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(file, `${key}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return key;
}

export function keyEqual(given, expected) {
  const right = Buffer.from(String(expected ?? ''), 'utf8');
  if (!right.length) return false;
  const left = Buffer.from(String(given ?? ''), 'utf8');
  if (left.length !== right.length) {
    crypto.timingSafeEqual(right, right);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

// 预留面向云端多成员部署的结构化鉴权结果；当前单口令阶段保持 admin + owner=null。
export function verifyAccess(given, expected) {
  if (keyEqual(given, expected)) {
    return { ok: true, role: 'admin', owner: null };
  }
  return { ok: false, role: null, owner: null };
}

export function readCookie(header, name = COOKIE_NAME) {
  for (const part of String(header || '').split(';')) {
    const text = part.trim();
    const eq = text.indexOf('=');
    if (eq <= 0) continue;
    if (text.slice(0, eq) !== name) continue;
    try { return decodeURIComponent(text.slice(eq + 1)); }
    catch { return ''; }
  }
  return '';
}

export function cookieHeader(key, { secure = false } = {}) {
  const parts = [`${COOKIE_NAME}=${encodeURIComponent(key)}`, 'Path=/', 'Max-Age=31536000', 'HttpOnly', 'SameSite=Lax'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
