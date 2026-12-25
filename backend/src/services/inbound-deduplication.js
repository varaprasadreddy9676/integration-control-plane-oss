'use strict';

const crypto = require('crypto');

const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const digest = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function getPath(value, path) {
  if (typeof path !== 'string' || !path) return undefined;
  return path.split('.').reduce((result, key) => result == null ? undefined : result[key], value);
}

/**
 * The caller's own identity for this request: an idempotency header, or the configured id inside the payload.
 * Null when the caller gave none. A matching body alone is not an identity: the same lookup may be asked twice,
 * and "send it again" is a real request, so those must reach the partner.
 */
function requestIdentity({ headers = {}, body = {}, payloadIdPath }) {
  const lowered = Object.fromEntries(Object.entries(headers || {}).map(([name, value]) => [name.toLowerCase(), Array.isArray(value) ? value[0] : value]));
  const idempotencyKey = lowered['idempotency-key'] || lowered['x-idempotency-key'];
  if (idempotencyKey) return `idempotency:${String(idempotencyKey)}`;
  const payloadId = getPath(body, payloadIdPath);
  return payloadId !== undefined && payloadId !== null && payloadId !== '' ? `payload:${String(payloadId)}` : null;
}

function createInboundDedupeKey({ orgId, integrationId = '', ...request }) {
  const identity = requestIdentity(request);
  return identity && digest(`${Number(orgId)}:${String(integrationId)}:${identity}`);
}

/**
 * Claim a request that carries an identity. Without one there is nothing to claim and the request goes ahead.
 * A repeat reports whether the first request finished, so a caller is never told "success" for work still running.
 */
async function claimInboundRequest(db, input, now = new Date()) {
  const windowMs = input.windowMs ?? DEFAULT_WINDOW_MS;
  const key = createInboundDedupeKey(input);
  if (!key) return { claimed: true, key: null };
  const expiresAt = new Date(now.getTime() + windowMs);
  const claims = db.collection('inbound_request_dedup');
  const claim = { orgId: Number(input.orgId), integrationId: String(input.integrationId || ''), createdAt: now, expiresAt };
  try {
    await claims.insertOne({ _id: key, ...claim });
    return { claimed: true, key, expiresAt };
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }
  // The clean-up of expired claims runs about once a minute, so take over one that is already past its window.
  const { matchedCount } = await claims.updateOne({ _id: key, expiresAt: { $lte: now } }, { $set: claim, $unset: { completedAt: '' } });
  if (matchedCount) return { claimed: true, key, expiresAt };
  const existing = await claims.findOne({ _id: key }, { projection: { completedAt: 1 } });
  return { claimed: false, key, completed: Boolean(existing?.completedAt) };
}

/** Keep the claim when the caller got a success; free it otherwise, so an honest retry is sent again. */
async function settleInboundClaim(db, key, succeeded) {
  if (!key) return;
  const claims = db.collection('inbound_request_dedup');
  if (succeeded) await claims.updateOne({ _id: key }, { $set: { completedAt: new Date() } });
  else await claims.deleteOne({ _id: key });
}

module.exports = { DEFAULT_WINDOW_MS, createInboundDedupeKey, claimInboundRequest, settleInboundClaim };
