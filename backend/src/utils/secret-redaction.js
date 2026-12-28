'use strict';

const SECRET_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'apikey',
  'x-auth-token', 'cookie', 'set-cookie',
]);
const SECRET_QUERY = new Set(['token', 'key', 'secret', 'signature', 'sig', 'apikey', 'api_key', 'api-key', 'access_token', 'refresh_token', 'client_secret', 'password', 'pass', 'pwd', 'auth', 'bearer', 'code', 'private_key']);
const SECRET_VALUE_KEY = /^(access[-_]?token|refresh[-_]?token|id[-_]?token|token|auth[-_]?token|bearer|password|passwd|pwd|secret|client[-_]?secret|api[-_]?key|apikey|private[-_]?key|authorization|session[-_]?id|otp|setup[-_]?code)$/i;
const marker = (value) => /^\[REDACTED(?:\]|:fingerprint:[a-f0-9]{4}\])/.test(String(value))
  ? String(value)
  : '[REDACTED]';
const plain = (value) => value !== null && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const decode = (value) => { try { return decodeURIComponent(value.replace(/\+/g, ' ')); } catch (_) { return value; } };
const parseJsonDocument = (value) => {
  if (typeof value !== 'string' || value.length > 10 * 1024 * 1024) return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return plain(parsed) || Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
};

function redactUrl(value, replaceSecret) {
  if (typeof value !== 'string') return value;
  value = value.replace(/([a-z][a-z0-9+.-]*:\/\/)([^@/?#\s]+)(@)/ig, (_, prefix, userInfo, at) => {
    const split = userInfo.indexOf(':');
    return `${prefix}${split < 0 ? replaceSecret(userInfo) : `${userInfo.slice(0, split)}:${replaceSecret(userInfo.slice(split + 1))}`}${at}`;
  });
  const pathPatterns = [
    /^(https:\/\/hooks\.slack\.com\/services\/[^/?#]+\/[^/?#]+\/)([^/?#]+)/i,
    /^(https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/)([^/?#]+)/i,
  ];
  for (const pattern of pathPatterns) value = value.replace(pattern, (_, prefix, secret) => `${prefix}${replaceSecret(secret)}`);
  if (!value.includes('?')) return value;
  try {
    const url = new URL(value);
    for (const [name, entry] of url.searchParams.entries()) {
      if (SECRET_QUERY.has(name.toLowerCase())) url.searchParams.set(name, replaceSecret(entry));
    }
    return url.toString();
  } catch (_) {
    return value.replace(/([?&])([^=&#]+)=([^&#]*)/g, (full, separator, name, entry) =>
      SECRET_QUERY.has(decode(name).toLowerCase()) ? `${separator}${name}=${encodeURIComponent(replaceSecret(decode(entry)))}` : full);
  }
}

/** Redact credentials from the persisted/read model shape without mutating input. */
// Often typed among an integration's sign-in headers, and never a secret.
const ORDINARY_HEADERS = new Set(['content-type', 'accept', 'accept-language', 'accept-encoding', 'user-agent', 'content-language', 'cache-control']);

function redactSecrets(input, { authHeaders = [], credentialValues = [] } = {}) {
  const customHeaders = new Set(authHeaders.map((name) => String(name).toLowerCase()));
  const secrets = new Set(credentialValues.filter((value) => value !== undefined && value !== null && String(value).length >= 6).map(String));
  const shortKnownSecrets = credentialValues.filter((value) => value !== undefined && value !== null && String(value).length > 0 && String(value).length < 6).map(String);
  const rememberSecret = (value) => {
    const secret = String(value);
    if (secret.length >= 6 && !/^\[REDACTED/.test(secret)) secrets.add(secret);
  };
  const sensitiveHeader = (name) => SECRET_HEADERS.has(String(name).toLowerCase()) || /(?:auth|token|secret|api[-_]?key|cookie|session|credential|signature)/i.test(String(name)) || (customHeaders.has(String(name).toLowerCase()) && !ORDINARY_HEADERS.has(String(name).toLowerCase()));
  const seenForWalk = new WeakSet();
  const seenForCollect = new WeakSet();
  const redactCredentialEcho = (value) => {
    const longScrubbed = [...secrets].filter(Boolean).sort((a, b) => b.length - a.length)
      .reduce((output, secret) => output.split(secret).join('[REDACTED:credential]'), value);
    return shortKnownSecrets.reduce((output, secret) => output.replace(
      new RegExp(`(^|[^A-Za-z0-9])${secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^A-Za-z0-9])`, 'g'),
      '$1[REDACTED:credential]'
    ), longScrubbed);
  };

  const redactInlineUrls = (value) => value.replace(/https?:\/\/[^\s<>"']+/gi, (url) => redactUrl(url, (secret) => { secrets.add(secret); return marker(secret); }));

  function walk(value, key = '', inHeaders = false) {
    if (typeof value === 'string') {
      const parsed = parseJsonDocument(value);
      if (parsed) return JSON.stringify(walk(parsed, key, inHeaders));
      if (/^(?:url|targetUrl|requestUrl)$/i.test(key)) {
        const safeUrl = redactUrl(value, (secret) => { rememberSecret(secret); return marker(secret); });
        return redactCredentialEcho(safeUrl);
      }
      return redactCredentialEcho(redactInlineUrls(value));
    }
    if (Array.isArray(value)) {
      if (seenForWalk.has(value)) return '[Circular]';
      seenForWalk.add(value);
      const output = value.map((child) => walk(child, key, inHeaders));
      seenForWalk.delete(value);
      return output;
    }
    if (!plain(value)) return value;
    if (seenForWalk.has(value)) return '[Circular]';
    seenForWalk.add(value);
    const output = {};
    for (const [name, child] of Object.entries(value)) {
      const headerContainer = inHeaders || /^(?:headers|requestHeaders|responseHeaders|inboundRequestHeaders)$/i.test(key);
      if (headerContainer && sensitiveHeader(name) && child !== null && child !== undefined) {
        const text = Array.isArray(child) ? child.join(', ') : String(child);
        if (/^\[REDACTED/.test(text)) { output[name] = text; continue; }
        if (text) rememberSecret(text);
        const bearer = text.match(/^\s*Bearer\s+(.+)$/i);
        if (bearer && bearer[1]) rememberSecret(bearer[1]);
        output[name] = marker(text);
      } else if (SECRET_VALUE_KEY.test(name) && child !== null && child !== undefined) {
        if (typeof child === 'string' && child && child.length >= 6 && !/^\[REDACTED/.test(child)) secrets.add(child);
        output[name] = typeof child === 'string' && /^\[REDACTED/.test(child) ? child : marker(typeof child === 'string' ? child : JSON.stringify(child));
      } else {
        output[name] = walk(child, name, headerContainer);
      }
    }
    seenForWalk.delete(value);
    return output;
  }
  // Learn standard and configured header secrets before scrubbing echoed strings.
  function collect(value, key = '', inHeaders = false) {
    if (typeof value === 'string') {
      const parsed = parseJsonDocument(value);
      if (parsed) collect(parsed, key, inHeaders);
      return;
    }
    if (Array.isArray(value)) {
      if (seenForCollect.has(value)) return;
      seenForCollect.add(value);
      value.forEach((item) => collect(item, key, inHeaders));
      seenForCollect.delete(value);
      return;
    }
    if (!plain(value)) return;
    if (seenForCollect.has(value)) return;
    seenForCollect.add(value);
    for (const [name, child] of Object.entries(value)) {
      const headerContainer = inHeaders || /^(?:headers|requestHeaders|responseHeaders|inboundRequestHeaders)$/i.test(key);
      if (headerContainer && sensitiveHeader(name) && child != null) {
        const text = Array.isArray(child) ? child.join(', ') : String(child);
        if (text && !/^\[REDACTED/.test(text)) rememberSecret(text);
        const bearer = text.match(/^\s*Bearer\s+(.+)$/i);
        if (bearer && bearer[1] && !/^\[REDACTED/.test(bearer[1])) rememberSecret(bearer[1]);
      } else if (SECRET_VALUE_KEY.test(name) && child != null) {
        if (typeof child === 'string' && child.length >= 6 && !/^\[REDACTED/.test(child)) secrets.add(child);
      } else if (typeof child === 'string' && /^(?:url|targetUrl|requestUrl)$/i.test(name)) {
        try {
          new URL(child, 'http://redaction.invalid').searchParams.forEach((entry, param) => { if (entry && SECRET_QUERY.has(param.toLowerCase())) rememberSecret(entry); });
          const pathMatches = [
            /^https:\/\/hooks\.slack\.com\/services\/[^/?#]+\/[^/?#]+\/([^/?#]+)/i,
            /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/([^/?#]+)/i,
          ];
          for (const pattern of pathMatches) { const match = child.match(pattern); if (match) rememberSecret(match[1]); }
          const userInfo = child.match(/^[a-z][a-z0-9+.-]*:\/\/[^:@/?#\s]+:([^@/?#\s]+)@/i);
          if (userInfo) rememberSecret(userInfo[1]);
        } catch (_) { /* invalid URL */ }
      } else collect(child, name, headerContainer);
    }
    seenForCollect.delete(value);
  }
  collect(input);
  return walk(input);
}

module.exports = { redactSecrets, SECRET_HEADERS, SECRET_QUERY };
