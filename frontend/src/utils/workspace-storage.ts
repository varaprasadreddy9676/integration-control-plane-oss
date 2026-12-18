/**
 * Safe browser localStorage wrapper for non-sensitive UI conveniences only.
 * Never stores secrets, payloads, credentials, tokens, or recipient values.
 */

const PREFIX = 'icp.convenience.';

const SENSITIVE_KEY_PATTERN =
  /(?:password|passphrase|secret|token|apikey|api_key|credential|auth|authorization|cookie|payload|body|header|recipient|email|phone|mobile|patient|mrn|ssn|dob|clientip|search|^q$|^query$|^to$|^cc$|^bcc$|^ip$)/i;

const EMAIL_VALUE_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const BEARER_OR_JWT_PATTERN = /^(?:Bearer\s+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/i;
const PHONE_VALUE_PATTERN = /^\+?\d[\d\s()-]{7,}\d$/;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key.trim());
}

export function isSensitiveValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    EMAIL_VALUE_PATTERN.test(trimmed) ||
    BEARER_OR_JWT_PATTERN.test(trimmed) ||
    PHONE_VALUE_PATTERN.test(trimmed)
  );
}

export function sanitizeLocalConvenienceValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    if (isSensitiveValue(value)) return undefined;
    return value.slice(0, 256);
  }
  if (Array.isArray(value)) {
    const cleaned = value
      .slice(0, 50)
      .map((item) => sanitizeLocalConvenienceValue(item, depth + 1))
      .filter((item) => item !== undefined);
    return cleaned;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k)) continue;
      const cleaned = sanitizeLocalConvenienceValue(v, depth + 1);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }
  return undefined;
}

export function readSafeConvenience<T>(key: string, fallback?: T): T | undefined {
  if (typeof window === 'undefined' || isSensitiveKey(key)) return fallback;
  try {
    const raw = window.localStorage.getItem(`${PREFIX}${key}`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const cleaned = sanitizeLocalConvenienceValue(parsed);
    return (cleaned === undefined ? fallback : cleaned) as T | undefined;
  } catch {
    return fallback;
  }
}

export function writeSafeConvenience(key: string, value: unknown): boolean {
  if (typeof window === 'undefined' || isSensitiveKey(key)) return false;
  try {
    const cleaned = sanitizeLocalConvenienceValue(value);
    if (cleaned === undefined) return false;
    window.localStorage.setItem(`${PREFIX}${key}`, JSON.stringify(cleaned));
    return true;
  } catch {
    return false;
  }
}

export function removeSafeConvenience(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${PREFIX}${key}`);
  } catch {
    // Ignore storage removal failures.
  }
}
