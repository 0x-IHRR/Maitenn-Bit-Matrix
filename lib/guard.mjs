// 本机 Host / 来源检查。支持快速隧道主机名与 VPS 显式配置的 allowedHosts（XM_ALLOWED_HOSTS）。
export function requestAllowed(req, { port, tunnelHostname = '', allowedHosts = [] }) {
  const host = String(req.headers.host || '').toLowerCase();
  const local = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const tunnel = String(tunnelHostname || '').toLowerCase();
  const extraHosts = new Set();
  for (const h of allowedHosts || []) {
    const clean = String(h || '').trim().toLowerCase();
    if (!clean) continue;
    extraHosts.add(clean);
    if (!clean.includes(':')) {
      extraHosts.add(`${clean}:${port}`);
      extraHosts.add(`${clean}:443`);
      extraHosts.add(`${clean}:80`);
    }
  }
  const hostOk = local.has(host)
    || (tunnel && (host === tunnel || host === `${tunnel}:443`))
    || extraHosts.has(host);
  if (!hostOk) return { ok: false, status: 403, error: '只接受本机、当前隧道或已配置允许的主机地址' };
  if (req.headers['sec-fetch-site'] === 'cross-site') return { ok: false, status: 403, error: '不允许跨站请求' };
  const origin = req.headers.origin;
  if (origin) {
    const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
    if (tunnel) allowed.add(`https://${tunnel}`);
    for (const h of extraHosts) {
      allowed.add(`https://${h}`);
      allowed.add(`http://${h}`);
    }
    if (!allowed.has(origin.toLowerCase())) return { ok: false, status: 403, error: '不允许跨站请求' };
  }
  return { ok: true, host, tunnel };
}
