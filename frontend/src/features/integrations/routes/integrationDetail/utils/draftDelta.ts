const SECRET_MASK = '********';

const SECRET_FIELD_NAMES = new Set([
  'password',
  'secret',
  'secrets',
  'signingsecret',
  'signingsecrets',
  'apikey',
  'api_key',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'authtoken',
  'clientsecret',
  'client_secret',
  'consumersecret',
  'tokensecret',
  'privatekey',
  'private_key',
  'tokenrequestbody',
  '_cachedtoken',
  '_tokenrefreshtoken',
]);

const URL_FIELDS = new Set(['targeturl', 'url', 'connectionstring', 'requesturl']);
const AUTH_CONFIG_FIELDS = new Set(['outgoingauthconfig', 'inboundauthconfig', 'authconfig']);
const AUTH_VALUE_FIELDS = new Set(['value', 'key']);
const HEADER_FIELDS = new Set(['customheaders', 'headers', 'requestheaders']);
const SECRET_HEADER_RE = /auth|api[-_]?key|(^|[-_])key$|token|secret|passw|signature|cookie|session/i;

const NON_CONFIG_KEYS = new Set([
  'id',
  '_id',
  'tenantId',
  'entityName',
  'orgId',
  'createdAt',
  'updatedAt',
  'liveRevision',
  'authType',
  'authConfig',
  'transformMode',
  'transformConfig',
]);

const isPlainObject = (v: unknown): v is Record<string, any> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function isSecretKey(key: string, parentKey = '', grandparentKey = ''): boolean {
  const lower = key.toLowerCase();
  if (SECRET_FIELD_NAMES.has(lower)) return true;
  if (AUTH_CONFIG_FIELDS.has(parentKey.toLowerCase()) && AUTH_VALUE_FIELDS.has(lower)) return true;
  if (parentKey.toLowerCase() === 'headers' && AUTH_CONFIG_FIELDS.has(grandparentKey.toLowerCase())) return true;
  if (HEADER_FIELDS.has(parentKey.toLowerCase()) && SECRET_HEADER_RE.test(key)) return true;
  return false;
}

function isMaskedValue(key: string, value: unknown, parentKey = '', grandparentKey = ''): boolean {
  if (value === SECRET_MASK) return true;
  if (Array.isArray(value) && isSecretKey(key, parentKey, grandparentKey)) {
    return value.includes(SECRET_MASK);
  }
  if (typeof value === 'string' && URL_FIELDS.has(key.toLowerCase()) && value.includes(SECRET_MASK)) {
    return true;
  }
  return false;
}

function stripUnchangedMasks(
  baseValue: unknown,
  candidateValue: unknown,
  key = '',
  parentKey = '',
  grandparentKey = ''
): unknown {
  if (candidateValue === undefined) return undefined;
  if (isMaskedValue(key, candidateValue, parentKey, grandparentKey)) {
    // Never round-trip masked secrets. If unchanged from base, omit from delta.
    if (JSON.stringify(baseValue) === JSON.stringify(candidateValue)) {
      return undefined;
    }
    // If a masked URL was edited while keeping a mask, keep omitting unchanged mask or let server validate.
    return undefined;
  }
  if (Array.isArray(candidateValue)) {
    const baseArr = Array.isArray(baseValue) ? baseValue : [];
    return candidateValue.map((item, idx) => {
      if (isPlainObject(item) && key === 'actions') {
        const match = item.id ? baseArr.find((b: any) => b?.id === item.id) : baseArr[idx];
        const cleaned = stripUnchangedMasks(match || {}, item, '', key, parentKey);
        return item.id && isPlainObject(cleaned) ? { id: item.id, ...cleaned } : cleaned;
      }
      return stripUnchangedMasks(baseArr[idx], item, key, parentKey, grandparentKey);
    });
  }
  if (isPlainObject(candidateValue)) {
    const baseObj = isPlainObject(baseValue) ? baseValue : {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(candidateValue)) {
      const cleaned = stripUnchangedMasks(baseObj[k], v, k, key, parentKey);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return candidateValue;
}

function diffObjectDelta(
  baseObj: Record<string, any>,
  candidateObj: Record<string, any>,
  parentKey = '',
  grandparentKey = ''
): Record<string, any> | undefined {
  const out: Record<string, any> = {};
  const keys = new Set([...Object.keys(baseObj || {}), ...Object.keys(candidateObj || {})]);
  for (const key of keys) {
    if (NON_CONFIG_KEYS.has(key)) continue;
    const a = baseObj?.[key];
    const b = candidateObj?.[key];
    if (b === undefined) continue;

    if (isMaskedValue(key, b, parentKey, grandparentKey)) {
      // Never include SECRET_MASK in draft delta.
      continue;
    }

    if (isPlainObject(a) && isPlainObject(b)) {
      const nested = diffObjectDelta(a, b, key, parentKey);
      if (nested && Object.keys(nested).length > 0) {
        out[key] = nested;
      }
      continue;
    }

    if (Array.isArray(b)) {
      const cleanedArr = stripUnchangedMasks(a, b, key, parentKey, grandparentKey);
      const baseCleaned = stripUnchangedMasks(a, a, key, parentKey, grandparentKey);
      if (JSON.stringify(baseCleaned) !== JSON.stringify(cleanedArr)) {
        out[key] = cleanedArr;
      }
      continue;
    }

    if (JSON.stringify(a) !== JSON.stringify(b)) {
      out[key] = b;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface ExtractDraftChangesOptions {
  clearedSecrets?: string[];
  revertedSecrets?: string[];
  keepReplacedSecrets?: string[];
}

export interface DraftChangesPayload {
  changes: Record<string, any>;
  clearedSecrets: string[];
  revertedSecrets: string[];
  keepReplacedSecrets: string[];
}

/**
 * Compute minimal changed-field delta between `baseIntegration` and `candidatePayload`
 * without ever round-tripping masked secret values (`********`) and preserving destination IDs.
 */
export function extractDraftChanges(
  baseIntegration: Record<string, any>,
  candidatePayload: Record<string, any>,
  options: ExtractDraftChangesOptions = {}
): DraftChangesPayload {
  const changes = diffObjectDelta(baseIntegration || {}, candidatePayload || {}) || {};
  const clearedSecrets = [...new Set(options.clearedSecrets || [])];
  const revertedSecrets = [...new Set(options.revertedSecrets || [])];
  const keepReplacedSecrets = [...new Set(options.keepReplacedSecrets || [])];

  return {
    changes,
    clearedSecrets,
    revertedSecrets,
    keepReplacedSecrets,
  };
}

/**
 * Overlay a server draft's patch onto the base integration for displaying/editing in the form.
 */
export function applyServerDraftToIntegration(
  baseIntegration: Record<string, any> | undefined,
  draft: { patch?: Record<string, unknown>; clearedSecrets?: string[] } | null | undefined
): Record<string, any> | undefined {
  if (!baseIntegration) return baseIntegration;
  if (!draft) return baseIntegration;

  const mergeDeep = (base: any, patch: any): any => {
    if (!isPlainObject(patch)) return patch;
    const next = isPlainObject(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (k === 'actions' && Array.isArray(v)) {
        const baseActions = Array.isArray(next.actions) ? next.actions : [];
        next.actions = v.map((patchAction: any) => {
          const match = patchAction?.id ? baseActions.find((a: any) => a?.id === patchAction.id) : null;
          return match ? mergeDeep(match, patchAction) : patchAction;
        });
      } else if (isPlainObject(v) && isPlainObject(next[k])) {
        next[k] = mergeDeep(next[k], v);
      } else {
        next[k] = v;
      }
    }
    return next;
  };

  const merged = mergeDeep(baseIntegration, draft.patch || {});
  for (const path of draft.clearedSecrets || []) {
    const parts = path.split('.').filter(Boolean);
    let cur = merged;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!cur || typeof cur !== 'object') break;
      cur = cur[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (cur && typeof cur === 'object' && last) {
      delete cur[last];
    }
  }
  return merged;
}
