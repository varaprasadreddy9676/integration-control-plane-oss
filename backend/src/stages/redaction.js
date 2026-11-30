'use strict';

/**
 * Field-level redaction: which payload paths a delivery must never store.
 *
 * `stages/mask.js` already redacts credentials, credential-named keys, URL
 * secrets and a stage's own declared sensitive paths. What was missing is a
 * policy that applies to *every* stage of an integration without repeating it in
 * each one: personal data a tenant decides it never wants in a trace (a phone
 * number, a patient name).
 *
 * Resolution order, merged (never replaced):
 *   1. the organisation default — `redaction` on the `ui_config` document, which
 *      administrators already edit through the existing config API;
 *   2. the integration's own `redaction`.
 *
 * The policy only changes what is *recorded*. The real request is untouched:
 * masking happens in the recorder, after the call, before storage.
 */

const MAX_PATHS = 50;
const MAX_KEYS = 50;
const ORG_CACHE_TTL_MS = 60_000;
// A failed read is retried soon: an unreadable policy must not stay off for a minute.
const FAILURE_CACHE_TTL_MS = 5_000;

let orgCache = new Map(); // orgId -> { at, ttl, policy }
let integrationCache = new Map(); // integrationConfigId -> { at, ttl, policy }
let lastFailureLogAt = 0;

function warnPolicyUnreadable(scope, id, error) {
  const now = Date.now();
  if (now - lastFailureLogAt < 60_000) return;
  lastFailureLogAt = now;
  try {
    require('../logger').log('warn', 'Redaction policy could not be read; recording without it until it can', {
      scope,
      id: id === undefined || id === null ? null : String(id),
      error: error && error.message,
    });
  } catch (_ignored) {
    /* logging must never break a delivery */
  }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const cleanList = (value, max) => {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const text = entry.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
};

/** A policy from untrusted input (integration config, ui config, API body). */
function normalizeRedactionPolicy(input) {
  if (!isPlainObject(input)) return { paths: [], keys: [] };
  return {
    paths: cleanList(input.paths, MAX_PATHS),
    keys: cleanList(input.keys, MAX_KEYS),
  };
}

const union = (lists, max) => {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    for (const entry of list) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
      if (out.length >= max) return out;
    }
  }
  return out;
};

/** Merge policies left to right; later entries add, they never remove. */
function mergeRedactionPolicies(...policies) {
  const normalized = policies.filter(Boolean).map(normalizeRedactionPolicy);
  return {
    paths: union(normalized.map((policy) => policy.paths), MAX_PATHS),
    keys: union(normalized.map((policy) => policy.keys), MAX_KEYS),
  };
}

const policyFromIntegration = (integration) =>
  normalizeRedactionPolicy(isPlainObject(integration) ? integration.redaction : null);

/**
 * The organisation default. Cached for a minute: a delivery must never wait on
 * configuration, and a failure here falls back to the integration's own policy
 * rather than blocking the send.
 */
async function resolveOrgRedactionPolicy(orgId) {
  const key = orgId === undefined || orgId === null ? 'default' : String(orgId);
  const cached = orgCache.get(key);
  if (cached && Date.now() - cached.at < cached.ttl) return cached.policy;

  let policy = { paths: [], keys: [] };
  let ttl = ORG_CACHE_TTL_MS;
  try {
    // Required lazily so the module stays usable in tests without a database.
    const uiConfig = require('../data/ui-config');
    const config = await uiConfig.getUiConfigForEntity(orgId);
    policy = normalizeRedactionPolicy(config && config.redaction);
  } catch (error) {
    policy = { paths: [], keys: [] };
    ttl = FAILURE_CACHE_TTL_MS;
    warnPolicyUnreadable('organisation', orgId, error);
  }
  orgCache.set(key, { at: Date.now(), ttl, policy });
  return policy;
}

/** The effective policy for one delivery: organisation default + integration. */
async function effectiveRedaction(orgId, integration) {
  const orgPolicy = await resolveOrgRedactionPolicy(orgId);
  return mergeRedactionPolicies(orgPolicy, policyFromIntegration(integration));
}

/**
 * Every stage of a delivery records under the same policy. A stage's own
 * declarations are kept and the policy is added, so an integration-wide rule
 * cannot be narrowed by a stage.
 */
function applyRedactionToStages(stages, policy) {
  if (!Array.isArray(stages) || stages.length === 0) return stages || [];
  const merged = normalizeRedactionPolicy(policy);
  if (merged.paths.length === 0 && merged.keys.length === 0) return stages;
  return stages.map((stage) => {
    const recording = isPlainObject(stage.recording) ? stage.recording : {};
    return {
      ...stage,
      recording: {
        ...recording,
        sensitivePaths: union(
          [normalizeRedactionPolicy({ paths: recording.sensitivePaths }).paths, merged.paths],
          MAX_PATHS
        ),
        sensitiveKeys: union(
          [normalizeRedactionPolicy({ keys: recording.sensitiveKeys }).keys, merged.keys],
          MAX_KEYS
        ),
      },
    };
  });
}

/** The integration's own policy by id, cached like the organisation default. */
async function resolveIntegrationRedactionPolicy(integrationConfigId) {
  if (integrationConfigId === undefined || integrationConfigId === null || integrationConfigId === '') {
    return { paths: [], keys: [] };
  }
  const key = String(integrationConfigId);
  const cached = integrationCache.get(key);
  if (cached && Date.now() - cached.at < cached.ttl) return cached.policy;

  let policy = { paths: [], keys: [] };
  let ttl = ORG_CACHE_TTL_MS;
  try {
    const integrations = require('../data/integrations');
    const integration = await integrations.getIntegrationById(integrationConfigId);
    policy = policyFromIntegration(integration);
  } catch (error) {
    ttl = FAILURE_CACHE_TTL_MS;
    warnPolicyUnreadable('integration', integrationConfigId, error);
  }
  integrationCache.set(key, { at: Date.now(), ttl, policy });
  return policy;
}

/** The fields of a delivery log that hold payloads (request, response, event). */
const LOG_PAYLOAD_FIELDS = ['originalPayload', 'requestPayload', 'responseBody', 'request.body', 'response.body'];

const getField = (doc, path) => path.split('.').reduce((value, key) => (isPlainObject(value) ? value[key] : undefined), doc);

function setField(doc, path, value) {
  const [head, ...rest] = path.split('.');
  if (rest.length === 0) return { ...doc, [head]: value };
  const child = isPlainObject(doc[head]) ? doc[head] : {};
  return { ...doc, [head]: setField(child, rest.join('.'), value) };
}

/** A payload with the policy applied: objects directly, JSON text parsed and re-serialised. */
function redactValue(value, masker) {
  if (isPlainObject(value) || Array.isArray(value)) return masker.maskJson(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
    try {
      return JSON.stringify(masker.maskJson(JSON.parse(trimmed)));
    } catch (_error) {
      return value;
    }
  }
  return value;
}

/**
 * Apply the organisation + integration policy to a delivery log before it is
 * stored. Only what is *recorded* changes; the request that was sent is not
 * touched. A redacted log is marked, so replay can refuse to resend it (a
 * replay from the log would otherwise send the redacted values to the partner).
 *
 * @returns {Promise<{ doc: object, applied: boolean }>} a copy; the input is not changed
 */
async function redactForStorage(orgId, integrationConfigId, doc, fields = LOG_PAYLOAD_FIELDS) {
  if (!isPlainObject(doc)) return { doc, applied: false };
  const policy = mergeRedactionPolicies(
    await resolveOrgRedactionPolicy(orgId),
    await resolveIntegrationRedactionPolicy(integrationConfigId)
  );
  if (policy.paths.length === 0 && policy.keys.length === 0) return { doc, applied: false };

  const { createMasker } = require('./mask');
  const masker = createMasker({ sensitivePaths: policy.paths, sensitiveKeys: policy.keys });
  let out = doc;
  let touched = false;
  for (const field of fields) {
    const value = getField(out, field);
    if (value === undefined || value === null) continue;
    out = setField(out, field, redactValue(value, masker));
    touched = true;
  }
  if (!touched) return { doc, applied: false };
  return { doc: { ...out, redaction: { applied: true, paths: policy.paths, keys: policy.keys } }, applied: true };
}

/** Tests only: forget the cached policies. */
function __resetRedactionCache() {
  orgCache = new Map();
  integrationCache = new Map();
  lastFailureLogAt = 0;
}

module.exports = {
  MAX_PATHS,
  MAX_KEYS,
  normalizeRedactionPolicy,
  mergeRedactionPolicies,
  policyFromIntegration,
  resolveOrgRedactionPolicy,
  effectiveRedaction,
  applyRedactionToStages,
  resolveIntegrationRedactionPolicy,
  redactForStorage,
  LOG_PAYLOAD_FIELDS,
  __resetRedactionCache,
};
