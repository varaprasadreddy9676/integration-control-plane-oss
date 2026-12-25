'use strict';

/**
 * Strip secrets, recipients, activation state, runtime metadata, and old
 * destination ids when duplicating an integration (issue #34).
 *
 * The resulting object is safe to pass to `data.addIntegration`, which
 * generates a fresh signing secret and assigns fresh permanent destination ids
 * via `assignIdsOnCreate`.
 */

const { SECRET_MASK, isSecretField, isPlainObject, splitUrlSecrets } = require('./integration-secrets');

const OMIT_TOP_LEVEL = [
  'id',
  '_id',
  'entityName',
  'createdAt',
  'updatedAt',
  'liveRevision',
  'idempotencyKey',
  'idempotencyFingerprint',
  'circuitState',
  'consecutiveFailures',
  'failuresInARow',
  'failingSince',
  'lastFailureMessage',
  'signingSecret',
  'signingSecrets',
  'primaryActionId',
];

const RECIPIENT_FIELDS = new Set([
  'to',
  'cc',
  'bcc',
  'recipient',
  'recipients',
  'recipientemail',
  'recipientemails',
  'toemail',
  'toemails',
  'ccemails',
  'bccemails',
  'tophone',
  'phonenumber',
  'phonenumbers',
  'recipientid',
  'recipientids',
  'devicetoken',
  'devicetokens',
  'chatid',
  'channelid',
  'phone',
  'mobile',
  'msisdn',
  'wa_id',
  'email',
  'emails',
]);

const COMMUNICATION_SENSITIVE_FIELDS = new Set([
  'username',
  'password',
  'accesstoken',
  'authkey',
  'privatekey',
  'apikey',
  'token',
  'secret',
  'fromemail',
  'phonenumberid',
  'clientemail',
  'senderid',
  'defaultprofilekey',
]);

// Containers whose keys reference payload fields or expressions, not live recipients.
const PRESERVE_SUBTREES = new Set([
  'mappingDefinition',
  'transformation',
  'requestTransformation',
  'responseTransformation',
  'subjectExtraction',
  'conditionConfig',
  'lifecycleRules',
  'preDeliveryChecks',
  'responseRules',
]);

const SECRET_PATH_URLS = [
  /^https:\/\/hooks\.slack\.com\/services\//i,
  /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\//i,
  /^https:\/\/[^/?#]+\.webhook\.office\.com\/webhookb2\//i,
];

const SECRET_QUERY_PARAM =
  /^(api[-_]?key|apikey|key|token|access[-_]?token|auth|authorization|secret|client[-_]?secret|password|pass|pwd|sig|signature|code)$/i;

const URL_FIELDS = new Set(['targeturl', 'url', 'requesturl']);

function clearValue(value) {
  if (Array.isArray(value)) return [];
  if (isPlainObject(value)) return {};
  return '';
}

function stripUrlCredentials(url) {
  if (typeof url !== 'string' || !url) return url;
  if (url.includes(SECRET_MASK)) return '';
  if (SECRET_PATH_URLS.some((pattern) => pattern.test(url))) return '';

  const { secrets } = splitUrlSecrets(url);
  if (secrets.length === 0) return url;

  let cleaned = url.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^:@/?#\s]+:[^@/?#\s]+@)/i, '$1');
  if (cleaned.includes('?')) {
    try {
      const parsed = new URL(cleaned);
      for (const name of [...parsed.searchParams.keys()]) {
        if (SECRET_QUERY_PARAM.test(name)) parsed.searchParams.delete(name);
      }
      cleaned = parsed.toString();
    } catch {
      cleaned = cleaned.replace(/([?&])([^=&#]+)=([^&#]*)/g, (full, sep, name) =>
        SECRET_QUERY_PARAM.test(name) ? '' : full
      );
      cleaned = cleaned.replace(/\?&/, '?').replace(/[?&]$/, '');
    }
  }
  return cleaned.includes(SECRET_MASK) ? '' : cleaned;
}

function stripEnvironmentVariables(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => (isPlainObject(entry) ? { ...entry, value: '' } : entry));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) out[key] = '';
    return out;
  }
  return value;
}

function walkStrip(value, { parentKey = '', grandparentKey = '', inCommunication = false } = {}) {
  if (Array.isArray(value)) {
    return value.map((item) => walkStrip(item, { parentKey, grandparentKey, inCommunication }));
  }
  if (!isPlainObject(value)) {
    return value === SECRET_MASK ? '' : value;
  }

  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (PRESERVE_SUBTREES.has(key)) {
      out[key] = structuredClone(child);
      continue;
    }

    const lower = key.toLowerCase();

    if (lower === 'connectionstring') {
      out[key] = '';
      continue;
    }
    if (lower === 'environmentvariables') {
      out[key] = stripEnvironmentVariables(child);
      continue;
    }
    if (isSecretField(key, parentKey, grandparentKey)) {
      out[key] = clearValue(child);
      continue;
    }
    if (RECIPIENT_FIELDS.has(lower)) {
      out[key] = clearValue(child);
      continue;
    }
    if (inCommunication && COMMUNICATION_SENSITIVE_FIELDS.has(lower)) {
      out[key] = clearValue(child);
      continue;
    }
    if (URL_FIELDS.has(lower) && typeof child === 'string') {
      out[key] = stripUrlCredentials(child);
      continue;
    }

    out[key] = walkStrip(child, {
      parentKey: key,
      grandparentKey: parentKey,
      inCommunication: inCommunication || lower === 'communicationconfig',
    });
  }
  return out;
}

/**
 * Returns a fresh copy of `integration` safe for creating a duplicate:
 * - inactive, unheld, unsigned
 * - no secrets or embedded URL credentials
 * - no recipients
 * - no old destination ids
 */
function stripForDuplicate(integration) {
  const source = integration && typeof integration === 'object' ? integration : {};
  const clone = {};
  for (const [key, value] of Object.entries(source)) {
    if (OMIT_TOP_LEVEL.includes(key)) continue;
    clone[key] = value;
  }

  const stripped = walkStrip(clone);

  // Strip permanent ids from each action so assignIdsOnCreate gives fresh ids.
  if (Array.isArray(stripped.actions)) {
    stripped.actions = stripped.actions.map((action) => {
      if (!isPlainObject(action)) return action;
      const { id: _oldId, ...rest } = action;
      return rest;
    });
  }

  stripped.outgoingAuthConfig = {};
  stripped.authConfig = {};
  stripped.inboundAuthConfig = {};
  stripped.isActive = false;
  stripped.holdPaused = false;
  stripped.enableSigning = false;

  return stripped;
}

module.exports = {
  stripForDuplicate,
  stripUrlCredentials,
};
