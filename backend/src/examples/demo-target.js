'use strict';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_KEYS = 512;
// Preserve retry progress across the delivery worker's backoff window.
const TTL_MS = 30 * 60_000;
const attempts = new Map();

const isEnabled = () => process.env.DEMO_TARGET_ENABLED === 'true';

function parseDemoTargetUrl(raw) {
  if (!isEnabled()) return null;
  let url;
  try { url = new URL(String(raw)); } catch (_error) { return null; }
  if (url.protocol !== 'http:' || url.hostname !== 'demo.invalid' || url.port || url.username || url.password) return null;
  if (!['/demo-target/echo', '/demo-target/flaky', '/demo-target/slow'].includes(url.pathname)) return null;
  if ([...url.searchParams.keys()].some((key) => !['fail', 'ms'].includes(key))) return null;
  const fail = Number(url.searchParams.get('fail') || 0);
  const ms = Number(url.searchParams.get('ms') || 0);
  if (!Number.isInteger(fail) || fail < 0 || fail > 3 || !Number.isInteger(ms) || ms < 0 || ms > 1000) return null;
  if (url.pathname !== '/demo-target/flaky' && fail !== 0) return null;
  if (url.pathname !== '/demo-target/slow' && ms !== 0) return null;
  return { endpoint: url.pathname.split('/').pop(), fail, ms };
}

function prune(now = Date.now()) {
  for (const [key, entry] of attempts) if (entry.expiresAt <= now) attempts.delete(key);
  while (attempts.size > MAX_KEYS) attempts.delete(attempts.keys().next().value);
}

async function handleDemoRequest({ url, body, headers = {}, method = 'POST' }) {
  const target = parseDemoTargetUrl(url);
  if (!target) return null;
  const payload = Buffer.isBuffer(body)
    ? body
    : Buffer.from(body && typeof body === 'object' ? JSON.stringify(body) : (body == null ? '' : String(body)));
  if (payload.length > MAX_BODY_BYTES) return { status: 413, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'Demo payload exceeds 64 KB' }) };
  if (method !== 'POST') return { status: 405, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'POST required' }) };
  if (target.ms) await new Promise((resolve) => setTimeout(resolve, target.ms));
  let parsed = null;
  try { parsed = payload.length ? JSON.parse(payload.toString('utf8')) : null; } catch (_error) { parsed = payload.toString('utf8'); }
  if (target.endpoint === 'flaky') {
    const key = String(headers['x-demo-run-key'] || headers['X-Demo-Run-Key'] || 'shared');
    prune();
    const current = attempts.get(key) || { count: 0, expiresAt: Date.now() + TTL_MS };
    current.count += 1;
    attempts.set(key, current);
    if (current.count <= target.fail) {
      return { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '0' }, body: JSON.stringify({ ok: false, attempt: current.count, retryable: true }) };
    }
  }
  return { status: 200, headers: { 'content-type': 'application/json', 'x-demo-received': 'true' }, body: JSON.stringify({ ok: true, received: parsed, endpoint: target.endpoint }) };
}

module.exports = { MAX_BODY_BYTES, isEnabled, parseDemoTargetUrl, handleDemoRequest, _attempts: attempts };
