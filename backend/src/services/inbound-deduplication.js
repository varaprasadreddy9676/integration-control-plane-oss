'use strict';

const crypto = require('crypto');

const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const SIGNATURE_HEADERS = ['x-signature', 'x-hub-signature-256', 'signature'];
const digest = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.keys(value).sort().reduce((out, key) => { out[key] = canonical(value[key]); return out; }, {});
  return value;
}

function getPath(value, path) {
  if (typeof path !== 'string' || !path) return undefined;
  return path.split('.').reduce((result, key) => result == null ? undefined : result[key], value);
}

function createInboundDedupeKey({ orgId, integrationId = '', headers = {}, body = {}, payloadIdPath, windowMs = DEFAULT_WINDOW_MS, now = Date.now() }) {
  const lowered = Object.fromEntries(Object.entries(headers || {}).map(([name, value]) => [name.toLowerCase(), Array.isArray(value) ? value[0] : value]));
  const idempotencyKey = lowered['idempotency-key'] || lowered['x-idempotency-key'];
  let identity;
  if (idempotencyKey) identity = `idempotency:${String(idempotencyKey)}`;
  else {
    const payloadId = getPath(body, payloadIdPath);
    if (payloadId !== undefined && payloadId !== null && payloadId !== '') identity = `payload:${String(payloadId)}`;
    else {
      const signature = SIGNATURE_HEADERS.map((key) => lowered[key]).find(Boolean) || '';
      const bodyHash = digest(JSON.stringify(canonical(body)));
      const bucket = Math.floor(Number(now) / windowMs);
      identity = `body:${signature ? digest(String(signature)) + ':' : ''}${bodyHash}:${bucket}`;
    }
  }
  return digest(`${Number(orgId)}:${String(integrationId)}:${identity}`);
}

async function claimInboundRequest(db, input, now = new Date()) {
  const windowMs = input.windowMs ?? DEFAULT_WINDOW_MS;
  const key = createInboundDedupeKey({ ...input, windowMs, now: now.getTime() });
  const expiresAt = new Date(Math.ceil(now.getTime() / windowMs) * windowMs + windowMs);
  try {
    await db.collection('inbound_request_dedup').insertOne({ _id: key, orgId: Number(input.orgId), integrationId: String(input.integrationId || ''), createdAt: now, expiresAt });
    return { claimed: true, key, expiresAt };
  } catch (error) {
    if (error && error.code === 11000) return { claimed: false, key, expiresAt };
    throw error;
  }
}

module.exports = { DEFAULT_WINDOW_MS, createInboundDedupeKey, claimInboundRequest };
