// 从麦田 collector 复制的链接解析。只认 X 的状态链接，不打开浏览器。
export function normalizeIdentity(platform, value) {
  if (platform !== 'x') throw new Error('只支持 X');
  const handle = String(value || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw new Error('请填写平台账号用户名，不要填写昵称');
  return handle.toLowerCase();
}

export function postKey(platform, value) {
  if (platform !== 'x') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (!['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(host)) return null;
  return url.pathname.match(/^\/[^/]+\/status\/(\d+)(?:\/|$)/)?.[1] || null;
}
