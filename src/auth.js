import { createHash, timingSafeEqual } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest();

export function authorize(header, password = process.env.DASHBOARD_PASSWORD) {
  if (typeof password !== 'string' || password.length < 16) return 503;
  const match = typeof header === 'string' && /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if (!match || match[1].length > 1024) return 401;
  const supplied = Buffer.from(match[1], 'base64');
  return timingSafeEqual(digest(supplied), digest(`admin:${password}`)) ? 200 : 401;
}

export function authError(status) {
  const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' };
  if (status === 401) headers['WWW-Authenticate'] = 'Basic realm="Watermark dashboard", charset="UTF-8"';
  return new Response(status === 503 ? 'Dashboard access is not configured.' : 'Dashboard password required.', { status, headers });
}

export function permitsMutation({ origin, fetchSite, host }) {
  if (fetchSite === 'cross-site') return false;
  if (!origin) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}
