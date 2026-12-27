'use strict';

/**
 * Signing in for a short-lived token before a step's call. The step says where to
 * sign in, what to send (from a saved credential), where the token is in the
 * reply and how long it lasts; nothing here knows any particular service.
 *
 *   signIn: {
 *     url: 'https://api.example.com/auth/login',
 *     body: { email: '{{ credential.username }}', password: '{{ credential.password }}' },
 *     tokenPath: 'access',
 *     validForSeconds: 1800,
 *   }
 *
 * The token is kept in memory only, shared by calls made together, and replaced
 * a minute before it expires or as soon as the saved values change.
 */

const crypto = require('crypto');
const { parsePath } = require('./mask');

const DEFAULT_VALID_SECONDS = 300;
const RENEW_EARLY_SECONDS = 60;
const MAX_CACHED = 500;

const tokens = new Map();

const failed = (message) => Object.assign(new Error(message), { code: 'SIGN_IN_FAILED' });

/** Fill {{ credential.<field> }} in every text of the body. */
function fill(value, values) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*credential\.([A-Za-z0-9_-]+)\s*\}\}/g, (_match, field) => {
      if (values[field] === undefined || values[field] === null) throw failed(`The credential has no value for ${field}`);
      return String(values[field]);
    });
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, values));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, values)]));
  }
  return value;
}

function readToken(body, tokenPath) {
  let value;
  try {
    value = JSON.parse(body);
  } catch (_error) {
    throw failed('The sign-in reply is not JSON');
  }
  for (const segment of parsePath(tokenPath)) value = value === null || value === undefined ? undefined : value[segment];
  if (typeof value !== 'string' || !value) throw failed(`The sign-in reply has no token at ${tokenPath}`);
  return value;
}

async function fetchToken({ signIn, body, policy, send }) {
  const response = await send({
    method: signIn.method || 'POST',
    url: signIn.url,
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body,
    policy,
    timeoutMs: 10000,
    maxRedirects: 0,
  });
  // The reply is never quoted: a service may echo what was sent.
  if (response.status < 200 || response.status >= 300) throw failed(`Signing in was refused (HTTP ${response.status})`);
  return readToken(response.body, signIn.tokenPath);
}

async function signInToken({
  orgId, signIn, values, allowedOrigins = [], policy = {}, send = require('./http/client').request, now = Date.now,
}) {
  const allowed = allowedOrigins.map((origin) => new URL(origin).origin);
  if (!allowed.includes(new URL(signIn.url).origin)) throw failed('The sign-in address is not one of the allowed addresses');
  const body = JSON.stringify(fill(signIn.body || {}, values));
  const key = crypto.createHash('sha256').update(JSON.stringify([orgId, signIn.method || 'POST', signIn.url, signIn.tokenPath, body])).digest('hex');

  const held = tokens.get(key);
  if (held && held.until > now()) return held.token;

  const lifetime = Math.max((signIn.validForSeconds || DEFAULT_VALID_SECONDS) - RENEW_EARLY_SECONDS, 0);
  const token = fetchToken({ signIn, body, policy, send });
  if (tokens.size >= MAX_CACHED) tokens.delete(tokens.keys().next().value);
  const entry = { token, until: now() + lifetime * 1000 };
  tokens.set(key, entry);
  try {
    return await token;
  } catch (error) {
    if (tokens.get(key) === entry) tokens.delete(key);
    throw error;
  }
}

const clearSignInTokens = () => tokens.clear();

module.exports = { signInToken, clearSignInTokens };
