'use strict';

/**
 * The integration contract: one place that decides what a create/update payload
 * means, what it defaults to, and what is wrong with it.
 *
 * Two shapes are accepted:
 *   - v2:  { name, eventType, deliveries: [{ target: { url, method, authType, authConfig } }] }
 *   - v1 (legacy): { name, eventType, targetUrl, httpMethod, outgoingAuthType, ... }
 *
 * Both normalize to the same canonical value; the legacy fields the engine and
 * storage still use are derived from it (`legacy`), so this migration changes
 * what clients may send, not what is stored. Slice 6 flips the storage.
 *
 * One error shape for every path: `{ error, code, fields }`, where `fields` maps
 * a field path to its message so the form can highlight the input.
 *
 * Slice 6 (the shape migration): a stored integration now also carries
 * `schemaVersion: 2` and `deliveries[]`, derived from the legacy fields by
 * `toCanonical` and written beside them (`v2FieldsFor`). The engine and every
 * reader still use the legacy fields, so this is additive: a rollback is
 * dropping `schemaVersion` and `deliveries`, and `assertParity` is the check that
 * the two shapes still agree.
 */

const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE', 'GET'];
const DEFAULT_METHOD = 'POST';
const DEFAULT_AUTH_TYPE = 'NONE';
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_RETRY_COUNT = 3;
const DEFAULT_SCOPE = 'INCLUDE_CHILDREN';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** The first delivery's target, from either shape. */
function readTarget(body) {
  const deliveries = Array.isArray(body.deliveries) ? body.deliveries : null;
  if (deliveries && deliveries.length > 0) {
    const target = isPlainObject(deliveries[0].target) ? deliveries[0].target : null;
    if (target) {
      return {
        source: 'deliveries',
        url: text(target.url),
        method: text(target.method).toUpperCase() || DEFAULT_METHOD,
        authType: text(target.authType).toUpperCase() || DEFAULT_AUTH_TYPE,
        authConfig: isPlainObject(target.authConfig) ? target.authConfig : undefined,
        retryPolicy: isPlainObject(deliveries[0].retryPolicy) ? deliveries[0].retryPolicy : undefined,
        stages: Array.isArray(deliveries[0].stages) ? deliveries[0].stages : undefined,
      };
    }
  }
  return {
    source: 'legacy',
    url: text(body.targetUrl),
    method: text(body.httpMethod).toUpperCase() || DEFAULT_METHOD,
    authType: text(body.outgoingAuthType).toUpperCase() || DEFAULT_AUTH_TYPE,
    authConfig: isPlainObject(body.outgoingAuthConfig) ? body.outgoingAuthConfig : undefined,
  };
}

const isUrl = (value) => /^https?:\/\/\S+/i.test(value);

/**
 * Validate and normalize a create payload.
 *
 * @returns {{ ok: true, value: object, legacy: object } | { ok: false, error: string, code: string, fields: object }}
 */
function normalizeCreatePayload(input) {
  const body = isPlainObject(input) ? input : {};
  const fields = {};

  const name = text(body.name);
  if (!name) fields.name = 'Name is required';

  const eventType = text(body.eventType) || text(body.type);
  if (!eventType) fields.eventType = 'Event type is required';

  // One delivery per request until several deliveries are stored natively; the
  // rest must never be dropped without a word.
  if (Array.isArray(body.deliveries) && body.deliveries.length > 1) {
    fields.deliveries = 'Send one delivery per request for now; for several targets use actions';
  }

  const target = readTarget(body);
  const hasActions = Array.isArray(body.actions) && body.actions.length > 0;
  if (!target.url && !hasActions) {
    fields[target.source === 'deliveries' ? 'deliveries[0].target.url' : 'targetUrl'] = 'Target URL is required';
  } else if (target.url && !isUrl(target.url)) {
    fields[target.source === 'deliveries' ? 'deliveries[0].target.url' : 'targetUrl'] =
      'Target URL must start with http:// or https://';
  }
  if (target.url && !METHODS.includes(target.method)) {
    fields[target.source === 'deliveries' ? 'deliveries[0].target.method' : 'httpMethod'] =
      `HTTP method is one of ${METHODS.join(', ')}`;
  }

  const given = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  const timeoutMs = given(body.timeoutMs) ? Number(body.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const retryCount = given(body.retryCount) ? Number(body.retryCount) : DEFAULT_RETRY_COUNT;
  const scope = text(body.scope).toUpperCase() || DEFAULT_SCOPE;

  if (Object.keys(fields).length > 0) {
    const first = Object.values(fields)[0];
    return { ok: false, error: first, code: 'VALIDATION_ERROR', fields };
  }

  const delivery = {
    target: {
      url: target.url || null,
      method: target.method,
      authType: target.authType,
      ...(target.authConfig ? { authConfig: target.authConfig } : {}),
    },
    ...(target.retryPolicy ? { retryPolicy: target.retryPolicy } : {}),
    ...(target.stages ? { stages: target.stages } : {}),
  };

  const value = {
    name,
    eventType,
    scope,
    isActive: body.isActive !== false,
    deliveries: target.url ? [delivery] : [],
    ...(hasActions ? { actions: body.actions } : {}),
  };

  // What the storage layer and the engine read today. Derived, never hand-copied:
  // a change to the canonical shape cannot leave one of these behind.
  const legacy = {
    ...body,
    name,
    eventType,
    type: eventType,
    scope,
    isActive: value.isActive,
    httpMethod: target.method,
    targetUrl: target.url,
    outgoingAuthType: target.authType,
    outgoingAuthConfig: target.authConfig === undefined ? body.outgoingAuthConfig : target.authConfig,
    timeoutMs,
    retryCount,
    deliveries: value.deliveries.length ? value.deliveries : undefined,
  };

  return { ok: true, value, legacy };
}

/**
 * The v2 shape of a stored integration (v1 fields → deliveries[]).
 *
 * The engine and the store still read the legacy fields; v2 is derived from
 * them and written beside them (`v2FieldsFor`), so a reader can adopt the new
 * shape one at a time. The derivation is deterministic: the same document always
 * yields the same deliveries, which is what makes parity checkable.
 */
function toCanonical(integration) {
  const source = isPlainObject(integration) ? integration : {};
  const actions = Array.isArray(source.actions) ? source.actions : [];

  const deliveryFrom = (owner, name) => ({
    ...(name ? { name } : {}),
    target: {
      url: text(owner.targetUrl) || null,
      method: text(owner.httpMethod).toUpperCase() || DEFAULT_METHOD,
      authType: text(owner.outgoingAuthType).toUpperCase() || DEFAULT_AUTH_TYPE,
      ...(isPlainObject(owner.outgoingAuthConfig) ? { authConfig: owner.outgoingAuthConfig } : {}),
    },
    stages: Array.isArray(owner.stages) ? owner.stages : [],
  });

  return {
    schemaVersion: 2,
    name: text(source.name),
    eventType: text(source.eventType) || text(source.type),
    scope: text(source.scope).toUpperCase() || DEFAULT_SCOPE,
    isActive: source.isActive !== false,
    deliveries: actions.length > 0 ? actions.map((action) => deliveryFrom(action || {}, action && action.name)) : [deliveryFrom(source)],
  };
}

/** The fields written beside the legacy ones: the version and its deliveries. */
function v2FieldsFor(integration) {
  const canonical = toCanonical(integration);
  return { schemaVersion: canonical.schemaVersion, deliveries: canonical.deliveries };
}

/**
 * Does the stored v2 shape still describe the legacy fields?
 *
 * A difference means a write changed one without the other (an old code path, a
 * hand edit, a restore). The comparison is on what the shape promises — the
 * target, the method, the auth type and the steps of each delivery — not on
 * every field a delivery may one day hold.
 */
function assertParity(integration) {
  const source = isPlainObject(integration) ? integration : {};
  const expected = toCanonical(source).deliveries;
  const stored = Array.isArray(source.deliveries) ? source.deliveries : null;
  const differences = [];
  if (!stored) {
    return { ok: false, differences: ['deliveries is missing'] };
  }
  if (stored.length !== expected.length) {
    differences.push(`deliveries: stored ${stored.length}, derived ${expected.length}`);
  }
  const count = Math.max(stored.length, expected.length);
  for (let index = 0; index < count; index += 1) {
    const have = stored[index] || {};
    const want = expected[index] || {};
    const at = `deliveries[${index}]`;
    const haveTarget = isPlainObject(have.target) ? have.target : {};
    const wantTarget = isPlainObject(want.target) ? want.target : {};
    for (const field of ['url', 'method', 'authType']) {
      if ((haveTarget[field] || null) !== (wantTarget[field] || null)) {
        differences.push(`${at}.target.${field}: stored ${haveTarget[field]}, derived ${wantTarget[field]}`);
      }
    }
    const haveStages = Array.isArray(have.stages) ? have.stages.length : 0;
    const wantStages = Array.isArray(want.stages) ? want.stages.length : 0;
    if (haveStages !== wantStages) {
      differences.push(`${at}.stages: stored ${haveStages}, derived ${wantStages}`);
    }
  }
  return { ok: differences.length === 0, differences };
}

/** JSON with object keys sorted, so the same request always gives the same text. */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/**
 * What a create request asked for, as a short hash. A retry with the same
 * Idempotency-Key must ask for the same thing; a different request under a used
 * key is a client error, not a silent replay of the first one.
 */
function idempotencyFingerprint(body) {
  const source = isPlainObject(body) ? body : {};
  const { idempotencyKey: _key, idempotencyFingerprint: _fingerprint, ...rest } = source;
  return require('crypto').createHash('sha256').update(stableStringify(rest)).digest('hex');
}

module.exports = {
  idempotencyFingerprint,
  METHODS,
  DEFAULT_METHOD,
  DEFAULT_AUTH_TYPE,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_RETRY_COUNT,
  DEFAULT_SCOPE,
  normalizeCreatePayload,
  toCanonical,
  v2FieldsFor,
  assertParity,
};
