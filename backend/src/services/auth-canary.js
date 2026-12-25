'use strict';

/**
 * The auth canary: ask the partner whether it still accepts our credential,
 * before a business event has to fail first.
 *
 * It sends the cheapest possible request to the integration's own target — HEAD,
 * no body — through the same recorder every stage uses, so the probe is masked,
 * capped and readable as a cURL like any other call. What it answers:
 *
 *   credential-unusable the credential could not even be built: a token request
 *                      failed or a stored secret cannot be decrypted (the
 *                      silent-outage case this exists for)
 *   credential-refused 401/403: the partner rejected the credential
 *   ok                 2xx/3xx: the partner answered successfully (this proves the
 *                      credential only where the address requires one)
 *   reachable          400/404/405/…: the partner answered, which says nothing
 *                      either way about the credential (the address may not
 *                      accept HEAD)
 *   partner-error      5xx: the partner is unwell, not us
 *   unreachable        no answer (DNS, timeout, refused)
 *
 * Nothing is stored: the caller decides what to do with the outcome.
 */

const client = require('../stages/http/client');
const { createRecorder } = require('../stages/recorder');
const { buildAuthHeaders } = require('../processor/auth-helper');
const { mergeRedactionPolicies } = require('../stages/redaction');
const config = require('../config');

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_TIMEOUT_MS = 15000;

/** One word for the answer; the whole point of the canary. */
function classifyProbe({ statusCode, error } = {}) {
  if (error) return 'unreachable';
  const status = Number(statusCode);
  if (!Number.isFinite(status)) return 'unreachable';
  if (status === 401 || status === 403) return 'credential-refused';
  if (status >= 200 && status < 400) return 'ok';
  if (status >= 500) return 'partner-error';
  return 'reachable';
}

const MESSAGES = {
  ok: 'The partner answered successfully. This confirms the credential only if this address requires one.',
  'credential-refused': 'The partner refused the credential (401/403). Rotate it or check the auth type.',
  'credential-unusable':
    'The credential could not be used: the token request failed or the stored secret cannot be read. Check the credential settings and the server key.',
  reachable:
    'The partner answered without success. That does not confirm the credential either way: this address may not accept a HEAD request.',
  'partner-error': 'The partner is failing on its side (5xx). This does not say whether the credential works.',
  unreachable: 'The partner could not be reached (network, DNS or timeout).',
};

/**
 * Probe one integration's credential.
 *
 * @param {object} input
 * @param {number|string} input.orgId
 * @param {object} input.integration The stored integration (legacy fields).
 * @param {object|null} [input.redaction] The effective redaction policy.
 * @param {number} [input.timeoutMs]
 * @param {Function} [input.request] Injected for tests; defaults to the real client.
 * @param {Function|null} [input.admit] The org's outbound limits.
 */
async function probeIntegration({
  orgId,
  integration,
  redaction = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  request = client.request,
  admit = null,
}) {
  const url = String((integration && integration.targetUrl) || '').trim();
  if (!url) {
    return {
      outcome: 'unreachable',
      statusCode: null,
      durationMs: 0,
      message: 'This integration has no target URL to probe.',
      record: null,
    };
  }

  // Building the credential is part of the probe: a failed token request or an
  // unreadable stored secret is exactly what the canary must report, not a 500.
  let headers;
  try {
    headers = await buildAuthHeaders(integration, 'HEAD', url, { freshToken: true });
  } catch (caught) {
    // The reason stays in the server log: an auth error can quote part of a secret.
    try {
      require('../logger').log('warn', 'Auth canary could not build the credential', {
        orgId,
        integrationId: integration && integration.id,
        error: caught && caught.message,
      });
    } catch (_ignored) {
      /* logging must not change the answer */
    }
    return {
      outcome: 'credential-unusable',
      statusCode: null,
      durationMs: 0,
      message: MESSAGES['credential-unusable'],
      errorCode: caught && caught.code ? caught.code : 'CREDENTIAL',
      record: null,
    };
  }
  const policy = mergeRedactionPolicies(redaction);
  const origin = new URL(url).origin;
  const requestedTimeoutMs = Number(timeoutMs);
  const recorder = createRecorder({
    level: 'full',
    sensitivePaths: policy.paths,
    sensitiveKeys: policy.keys,
    credential: { origins: [origin], headers },
    policy: { allowPrivate: !(config.security && config.security.blockPrivateNetworks !== false) },
    request,
    limits: {
      callTimeoutMs: Math.min(Number.isFinite(requestedTimeoutMs) ? requestedTimeoutMs : DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS),
      maxCalls: 1,
    },
    admit: admit ? (call) => admit({ ...call, orgId }) : null,
  });

  const startedAt = Date.now();
  let statusCode = null;
  let error = null;
  try {
    const answer = await recorder.http({ method: 'HEAD', url });
    statusCode = answer.status;
  } catch (caught) {
    error = caught;
  }
  const durationMs = Date.now() - startedAt;
  const outcome = classifyProbe({ statusCode, error });
  const record = recorder.finish({
    outcome: error ? 'error' : 'ok',
    error: error ? String(error.message || error) : undefined,
  });

  return {
    outcome,
    statusCode,
    durationMs,
    message: MESSAGES[outcome] || MESSAGES.unreachable,
    errorCode: error ? error.code || 'NETWORK' : null,
    record,
  };
}

module.exports = { probeIntegration, classifyProbe, MESSAGES, DEFAULT_TIMEOUT_MS };
