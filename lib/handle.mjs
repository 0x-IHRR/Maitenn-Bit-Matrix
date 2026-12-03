// 进任何请求之前先校验。一个坏 handle 会让整批用户查询失败。
export const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

export function normalizeHandle(value) {
  const handle = String(value ?? '').trim().replace(/^@/, '');
  if (!HANDLE_RE.test(handle)) return null;
  return handle;
}

export function sameHandle(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}
