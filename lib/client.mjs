// ensure-server 用它探活。密钥只放在查询和 cookie 里，不写进错误文本。
export async function fetchAuthed(url, key) {
  const first = new URL(url);
  first.searchParams.set('key', key);
  const opened = await fetch(first, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
  if (opened.status !== 302) return opened;
  const cookies = typeof opened.headers.getSetCookie === 'function' ? opened.headers.getSetCookie() : [opened.headers.get('set-cookie') || ''];
  const raw = cookies.find(item => item.startsWith('xm_key='));
  const token = raw && raw.split(';')[0].slice('xm_key='.length);
  if (!token) return opened;
  const next = new URL(opened.headers.get('location') || '/', first);
  return fetch(next, { headers: { cookie: `xm_key=${token}` }, redirect: 'manual', signal: AbortSignal.timeout(2000) });
}
