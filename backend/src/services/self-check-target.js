'use strict';

/**
 * The gateway's own test destination for the post-restart check. Requests to
 * http://self-check.invalid/echo are answered in-process (never resolved, never
 * connected to) and only when they carry this process's secret header, so no
 * ordinary integration can use it to fake a successful delivery.
 */
const crypto = require('crypto');

const HOST = 'self-check.invalid';
const URL_ECHO = `http://${HOST}/echo`;
const HEADER = 'x-gateway-self-check';
const token = crypto.randomBytes(24).toString('hex');

function headerValue(headers = {}) {
  const key = Object.keys(headers).find((name) => name.toLowerCase() === HEADER);
  return key ? String(headers[key]) : null;
}

async function handleSelfCheckRequest({ url, headers = {}, method = 'POST' }) {
  let parsed;
  try { parsed = new URL(String(url)); } catch (_error) { return null; }
  if (parsed.protocol !== 'http:' || parsed.hostname !== HOST || parsed.pathname !== '/echo') return null;
  const supplied = headerValue(headers);
  const ok = supplied && supplied.length === token.length && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(token));
  if (!ok) return { status: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'Self-check destination only answers the gateway itself' }) };
  if (method !== 'POST') return { status: 405, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'POST required' }) };
  return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ok: true, selfCheck: true }) };
}

module.exports = { HOST, URL_ECHO, HEADER, token, handleSelfCheckRequest };
