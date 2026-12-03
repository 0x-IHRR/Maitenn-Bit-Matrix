// 本机 Host / 来源检查。快速隧道的主机名只有写进 tunnel.json 之后才放行。
export function requestAllowed(req, { port, tunnelHostname = '' }) {
  const host = String(req.headers.host || '').toLowerCase();
  const local = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const tunnel = String(tunnelHostname || '').toLowerCase();
  const hostOk = local.has(host) || (tunnel && (host === tunnel || host === `${tunnel}:443`));
  if (!hostOk) return { ok: false, status: 403, error: '只接受本机或当前隧道地址' };
  if (req.headers['sec-fetch-site'] === 'cross-site') return { ok: false, status: 403, error: '不允许跨站请求' };
  const origin = req.headers.origin;
  if (origin) {
    const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
    if (tunnel) allowed.add(`https://${tunnel}`);
    if (!allowed.has(origin)) return { ok: false, status: 403, error: '不允许跨站请求' };
  }
  return { ok: true, host, tunnel };
}
