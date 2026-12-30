'use strict';

/**
 * Outbound OAUTH2 and CUSTOM tokens, kept with the integration they belong to
 * (outgoingAuthConfig._cachedToken, encrypted at rest and masked by the API).
 *
 * Each token is stored with a key made from the settings it was requested with
 * (endpoint, client, body, scope...). It is only used by, and only saved for, exactly
 * those settings: a destination with its own auth, or settings edited since, never match.
 */

const crypto = require('crypto');
const { log } = require('../logger');

const MAX_MARGIN_MS = 5 * 60 * 1000; // stop using a token this long before it expires...
const MARGIN_SHARE = 0.2; // ...or for the last fifth of its life, when that is shorter
const UNKNOWN_EXPIRY_MS = 10 * 60 * 1000; // the token endpoint gave no expiry

// Headers object built by buildAuthHeaders -> the token inside it.
const tokensInUse = new WeakMap();
// Token requests in progress, so concurrent deliveries share one.
const inFlight = new Map();

/** The id of an integration given as a stored document (_id), a mapped object (id), or the id itself. */
function integrationIdOf(target) {
  if (!target) return null;
  if (typeof target === 'string' || target._bsontype) return target;
  return target._id || target.id || null;
}

function tokenSettingsKey(authType, authConfig = {}) {
  const config = authConfig || {};
  const settings =
    authType === 'OAUTH2'
      ? [config.tokenUrl || config.tokenEndpoint, config.clientId, config.clientSecret, config.scope]
      : [config.tokenEndpoint, config.tokenRequestMethod, config.tokenRequestBody, config.tokenResponsePath, config.tokenExpiresInPath,
        // Added only when set, so tokens already cached for other integrations stay valid.
        ...[config.tokenRequestHeaders, config.tokenRequestQuery].filter((value) => value != null)];
  return crypto.createHash('sha256').update(JSON.stringify([authType, ...settings.map((value) => value ?? null)])).digest('hex');
}

/** When a new token expires: what the endpoint said, else the token's own `exp` (a JWT), else a short default. */
function tokenExpiry(expires, token, now = Date.now()) {
  const value = typeof expires === 'string' && expires.trim() !== '' && Number.isFinite(Number(expires)) ? Number(expires) : expires;
  if (typeof value === 'number' && value > 0) {
    // Usually a lifetime in seconds; anything this large is a point in time (seconds or milliseconds).
    if (value > 1e11) return new Date(value);
    return new Date(value > 1e9 ? value * 1000 : now + value * 1000);
  }
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(value);
  try {
    const { exp } = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    if (Number.isFinite(exp) && exp > 0) return new Date(exp * 1000);
  } catch (_notAJwt) {
    /* an opaque token says nothing about its expiry */
  }
  return new Date(now + UNKNOWN_EXPIRY_MS);
}

function usableToken(authConfig, settingsKey, now = Date.now()) {
  if (!authConfig?._cachedToken || authConfig._tokenSettingsKey !== settingsKey) return null;
  const expiresAt = Date.parse(authConfig._tokenExpiresAt);
  const fetchedAt = Date.parse(authConfig._tokenLastFetched);
  if (!Number.isFinite(expiresAt)) return null;
  const lifetime = Number.isFinite(fetchedAt) ? Math.max(0, expiresAt - fetchedAt) : Infinity;
  if (now >= expiresAt - Math.min(MAX_MARGIN_MS, lifetime * MARGIN_SHARE)) return null;
  return { token: authConfig._cachedToken, expiresAt: authConfig._tokenExpiresAt, cached: true };
}

async function configsCollection() {
  const mongodb = require('../mongodb');
  const db = await mongodb.getDbSafe();
  return { collection: db.collection('integration_configs'), toId: (id) => mongodb.toObjectId(id) };
}

async function readStored(integrationId) {
  try {
    const { collection, toId } = await configsCollection();
    return await collection.findOne(
      { _id: toId(integrationId) },
      { projection: { outgoingAuthType: 1, outgoingAuthConfig: 1, providerRef: 1 } }
    );
  } catch (err) {
    log('warn', 'Could not read the cached token', { integrationId: String(integrationId), error: err.message });
    return null;
  }
}

/** Save a token with its integration. A failure only costs another token request later. */
async function updateCachedToken(integrationId, tokenData, settingsKey) {
  try {
    const { collection, toId } = await configsCollection();
    const fields = {
      'outgoingAuthConfig._cachedToken': tokenData.token,
      'outgoingAuthConfig._tokenExpiresAt': tokenData.expiresAt,
      'outgoingAuthConfig._tokenLastFetched': new Date().toISOString(),
      'outgoingAuthConfig._tokenSettingsKey': settingsKey,
    };
    if (tokenData.refreshToken) fields['outgoingAuthConfig._tokenRefreshToken'] = tokenData.refreshToken;
    await collection.updateOne({ _id: toId(integrationId) }, { $set: fields });
    log('debug', 'Cached token updated in MongoDB', { integrationId: String(integrationId), expiresAt: tokenData.expiresAt });
  } catch (err) {
    log('warn', 'Failed to cache token in MongoDB', { integrationId: String(integrationId), error: err.message });
  }
}

/** Forget the token of an integration (stored document, mapped object or id). Without an id there is nothing to forget. */
async function clearCachedToken(target) {
  const integrationId = integrationIdOf(target);
  if (!integrationId) return;
  try {
    const { collection, toId } = await configsCollection();
    await collection.updateOne(
      { _id: toId(integrationId) },
      {
        $unset: {
          'outgoingAuthConfig._cachedToken': 1,
          'outgoingAuthConfig._tokenExpiresAt': 1,
          'outgoingAuthConfig._tokenRefreshToken': 1,
          'outgoingAuthConfig._tokenLastFetched': 1,
          'outgoingAuthConfig._tokenSettingsKey': 1,
        },
      }
    );
    log('info', 'Cleared cached token from MongoDB', { integrationId: String(integrationId) });
  } catch (err) {
    log('warn', 'Failed to clear cached token', { integrationId: String(integrationId), error: err.message });
  }
}

/**
 * @param {object} options
 * @param {object} options.integration
 * @param {object} options.authConfig the auth settings to use (with orgId)
 * @param {'OAUTH2'|'CUSTOM'} options.authType
 * @param {(authConfig: object) => Promise<{token, expiresAt, refreshToken?}>} options.fetchToken
 * @param {boolean} [options.fresh] ignore any cached token
 * @param {string} [options.rejectedToken] a cached token the partner refused
 */
async function getToken({ integration, authConfig, authType, fetchToken, fresh = false, rejectedToken = null }) {
  const settingsKey = tokenSettingsKey(authType, authConfig);
  const accept = (found) => (found && !fresh && found.token !== rejectedToken ? found : null);

  const held = accept(usableToken(authConfig, settingsKey));
  if (held) return held;

  const integrationId = integrationIdOf(integration);
  const flightKey = [authConfig.orgId, integrationId || '', settingsKey, fresh].join(':');
  const joined = inFlight.get(flightKey);
  if (joined) {
    const shared = await joined;
    if (shared.token !== rejectedToken) return shared;
  }

  const request = (async () => {
    const stored = integrationId ? await readStored(integrationId) : null;
    const saved = accept(usableToken(stored?.outgoingAuthConfig, settingsKey));
    if (saved) return saved;
    const tokenData = await fetchToken(authConfig);
    // Saved only for the settings the integration has now. A job or inbound integration that takes its
    // settings from a provider template has none of its own to compare with; the key still guards its use.
    const belongs = stored && (stored.providerRef || tokenSettingsKey(stored.outgoingAuthType, stored.outgoingAuthConfig) === settingsKey);
    if (belongs) await updateCachedToken(integrationId, tokenData, settingsKey);
    return tokenData;
  })();
  inFlight.set(flightKey, request);
  try {
    return await request;
  } finally {
    if (inFlight.get(flightKey) === request) inFlight.delete(flightKey);
  }
}

/** Remember which token `headers` carries, so a refused one can be replaced (see sendWithTokenRetry). */
function rememberToken(headers, tokenData, options) {
  tokensInUse.set(headers, { ...options, token: tokenData.token, cached: Boolean(tokenData.cached) });
}

/**
 * Send a request; if the partner refuses a cached token (401 or 403), send it once more with a new one.
 * The new token replaces the old in `headers` (changed in place) and in the URL.
 *
 * @param {{ headers: object, authHeaders?: object, url: string }} request authHeaders: what buildAuthHeaders returned, when copied into `headers`
 * @param {(url: string) => Promise<{status: number}>} send sends with the current `headers`
 */
async function sendWithTokenRetry({ headers, authHeaders = headers, url }, send) {
  const response = await send(url);
  const used = tokensInUse.get(authHeaders);
  if (!used?.cached || ![401, 403].includes(response.status)) return response;

  const names = Object.keys(headers).filter((name) => typeof headers[name] === 'string' && headers[name].includes(used.token));
  const inUrl = url.includes(encodeURIComponent(used.token));
  if (names.length === 0 && !inUrl) return response; // the request did not carry this token

  let renewed;
  try {
    renewed = await getToken({ ...used, rejectedToken: used.token });
  } catch (err) {
    log('warn', 'The partner refused the cached token and a new one could not be requested', { error: err.message });
    return response;
  }
  if (renewed.token === used.token) return response;
  for (const name of names) headers[name] = headers[name].split(used.token).join(renewed.token);
  log('info', 'The partner refused the cached token; sending again with a new one', { status: response.status });
  return send(inUrl ? url.split(encodeURIComponent(used.token)).join(encodeURIComponent(renewed.token)) : url);
}

module.exports = {
  UNKNOWN_EXPIRY_MS,
  clearCachedToken,
  getToken,
  rememberToken,
  sendWithTokenRetry,
  tokenExpiry,
  tokenSettingsKey,
  updateCachedToken,
};
