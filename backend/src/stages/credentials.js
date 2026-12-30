'use strict';

/**
 * Credentials for stage HTTP calls. A stage names its credential explicitly
 * (stage.auth); nothing is forwarded automatically. Values are resolved here, in
 * the parent, at call time (so rotation applies), handed to the recorder only for
 * the stage's allowed origins, and never reach the script or a record.
 *
 *   { credentialRef: 'cred_...' }  an org credential (credential_placeholders);
 *                                  returns its decrypted fields
 *   { source: 'integration' }      the integration's own outgoing auth and custom
 *                                  headers; returns those headers
 *
 * Resolves to null when the credential is missing, not filled in, or belongs to
 * another org: the stage then fails visibly instead of calling without it.
 */

const { log } = require('../logger');
const { request } = require('./http/client');
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;

function validTokenExchange(exchange, origins) {
  if (!exchange || !Array.isArray(origins) || origins.length !== 1) return false;
  try {
    const url = new URL(exchange.url);
    const headerFields = exchange.headerFields || {};
    return url.protocol === 'https:' && url.origin === origins[0] && !url.username && !url.password
      && !url.search && !url.hash && typeof exchange.responseField === 'string'
      && FIELD.test(exchange.responseField)
      && Array.isArray(exchange.bodyFields) && exchange.bodyFields.length > 0 && exchange.bodyFields.length <= 8
      && exchange.bodyFields.every(field => typeof field === 'string' && FIELD.test(field))
      && typeof headerFields === 'object' && !Array.isArray(headerFields) && Object.keys(headerFields).length <= 8
      && Object.entries(headerFields).every(([name, field]) => HEADER.test(name) && typeof field === 'string'
        && FIELD.test(field) && field !== 'accessToken' && !exchange.bodyFields.includes(field));
  } catch (_error) {
    return false;
  }
}

async function exchangeToken(auth, values) {
  const exchange = auth.tokenExchange;
  if (!validTokenExchange(exchange, auth.allowedOrigins)) return null;
  const headerFields = Object.entries(exchange.headerFields || {});
  const fields = [...exchange.bodyFields, ...headerFields.map(([, field]) => field)];
  if (fields.some(field => !Object.prototype.hasOwnProperty.call(values, field) || typeof values[field] !== 'string' || !values[field])) {
    return null;
  }
  const body = JSON.stringify(Object.fromEntries(exchange.bodyFields.map(field => [field, values[field]])));
  const headers = { 'Content-Type': 'application/json', ...Object.fromEntries(
    headerFields.map(([name, field]) => [name, values[field]])
  ) };
  const response = await request({
    url: exchange.url, method: 'POST', headers, body,
    timeoutMs: 5000, maxResponseBytes: 65536, maxRedirects: 0,
  });
  if (response.status < 200 || response.status >= 300 || response.bodyTruncated) return null;
  let decoded;
  try { decoded = JSON.parse(response.body); } catch (_error) { return null; }
  const token = decoded?.[exchange.responseField];
  if (typeof token !== 'string' || !token.trim()) return null;
  // Keep login fields out of the stage's outbound header templates after exchanging them.
  return { accessToken: token, ...Object.fromEntries(headerFields.map(([, field]) => [field, values[field]])) };
}

async function integrationHeaders(integration) {
  const { buildAuthHeaders } = require('../processor/auth-helper');
  const headers = { ...(await buildAuthHeaders(integration, 'GET', integration.targetUrl)) };
  for (const [name, value] of Object.entries(integration.customHeaders || {})) {
    if (typeof value === 'string') headers[name] = value;
  }
  return headers;
}

async function resolveCredential(orgId, auth, integration) {
  try {
    if (auth.source === 'integration') return integration ? await integrationHeaders(integration) : null;
    const credentials = require('../data/credentials');
    const values = await credentials.getCredentialSecretValues(orgId, auth.credentialRef);
    return values && auth.tokenExchange ? await exchangeToken(auth, values) : values;
  } catch (error) {
    log('warn', 'Stage credential could not be resolved', { orgId, credentialRef: auth.credentialRef || null, error: error.message });
    return null;
  }
}

module.exports = { resolveCredential, integrationHeaders, validTokenExchange };
