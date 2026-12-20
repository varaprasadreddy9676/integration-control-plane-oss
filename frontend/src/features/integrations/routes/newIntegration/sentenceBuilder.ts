/**
 * Live plain-language sentence builders for the new integration flows (#34),
 * plus redaction helper for recent real event samples.
 */

const AUTH_LABEL: Record<string, string> = {
  NONE: 'no sign-in',
  API_KEY: 'an API key header',
  BEARER: 'a bearer token',
  BASIC: 'username and password',
  HMAC: 'an HMAC signature',
};

const safeHost = (url?: string): string | null => {
  if (!url?.trim()) return null;
  try {
    return new URL(url.trim()).hostname || null;
  } catch {
    return null;
  }
};

export function buildOutboundSentence(input: {
  eventType?: string;
  customEventType?: string;
  targetUrl?: string;
  method?: string;
  authType?: string;
  mappingCount?: number;
  codeMode?: boolean;
  isActive?: boolean;
}): string {
  const event = input.eventType === 'new' ? input.customEventType?.trim() : input.eventType?.trim();
  const when =
    event === '*'
      ? 'When any event happens'
      : event
        ? `When ${event} happens`
        : 'When an event happens';

  const method = input.method || 'POST';
  const hasUrl = Boolean(input.targetUrl?.trim());
  const where = hasUrl ? `send a ${method} request to your destination` : 'send a request to a destination you choose';
  const auth = AUTH_LABEL[input.authType || 'NONE'] || 'no sign-in';

  const shape = input.codeMode
    ? 'transformed with your custom script'
    : input.mappingCount && input.mappingCount > 0
      ? `with ${input.mappingCount} mapped field${input.mappingCount === 1 ? '' : 's'}`
      : 'with the original event payload';

  const state = input.isActive ? 'Active.' : 'Starts inactive.';
  return `${when}, ${where} using ${auth}, ${shape}. ${state}`;
}

export function buildInboundSentence(input: {
  name?: string;
  address?: string;
  authType?: string;
  action?: 'HTTP' | 'COMMUNICATION';
  targetUrl?: string;
  method?: string;
  channel?: string;
  mappingCount?: number;
  isActive?: boolean;
}): string {
  const caller = input.address?.trim()
    ? `When a request arrives at /${input.address.trim()}`
    : 'When a request arrives at your inbound address';
  const auth = AUTH_LABEL[input.authType || 'NONE'] || 'no sign-in';
  const nextStep =
    input.action === 'COMMUNICATION'
      ? `send a ${(input.channel || 'EMAIL').toLowerCase()} message`
      : safeHost(input.targetUrl)
        ? `forward it with ${input.method || 'POST'} to your destination`
        : `forward it with ${input.method || 'POST'} to a service you choose`;
  const shape =
    input.mappingCount && input.mappingCount > 0
      ? ` after mapping ${input.mappingCount} field${input.mappingCount === 1 ? '' : 's'}`
      : '';
  const state = input.isActive ? 'Active.' : 'Starts inactive.';
  return `${caller} using ${auth}, ${nextStep}${shape}. ${state}`;
}

export function buildScheduledSentence(input: {
  preset?: string;
  time?: string;
  timezone?: string;
  source?: string;
  targetUrl?: string;
  mappingCount?: number;
  isActive?: boolean;
}): string {
  const schedulePhrase =
    input.preset === '15m'
      ? 'Every 15 minutes'
      : input.preset === 'hour'
        ? 'Every hour'
        : input.preset === 'weekday'
          ? `Every weekday at ${input.time || '09:00'}`
          : input.preset === 'custom'
            ? 'On your custom schedule'
            : `Every day at ${input.time || '09:00'}`;
  const tz = input.timezone?.trim() ? ` (${input.timezone.trim()})` : '';
  const sourcePhrase =
    input.source === 'SQL'
      ? 'query your SQL database'
      : input.source === 'MONGODB'
        ? 'query MongoDB'
        : 'read from your API source';
  const destPhrase = input.targetUrl?.trim() ? 'send results to your destination' : 'send results to a destination you choose';
  const shape =
    input.mappingCount && input.mappingCount > 0
      ? ` with ${input.mappingCount} mapped field${input.mappingCount === 1 ? '' : 's'}`
      : '';
  const state = input.isActive ? 'Active.' : 'Starts inactive.';
  return `${schedulePhrase}${tz}, ${sourcePhrase} and ${destPhrase}${shape}. ${state}`;
}

const SENSITIVE_KEY_PATTERN =
  /(?:password|passwd|pwd|secret|token|api[-_]?key|authorization|auth[-_]?header|credential|cookie|session|private[-_]?key|email|phone|mobile|msisdn|ssn|mrn|uhid|patient|dob|recipient|to|cc|bcc)/i;

const EMAIL_VALUE_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_VALUE_PATTERN = /^\+?[\d][\d\s()-]{6,}\d$/;

function redactString(value: string): string {
  if (EMAIL_VALUE_PATTERN.test(value.trim()) || PHONE_VALUE_PATTERN.test(value.trim())) {
    return '[REDACTED]';
  }
  return value.replace(/([?&](?:api[-_]?key|apikey|token|secret|key|auth|password|sig)=)([^&#]+)/gi, '$1[REDACTED]');
}

/**
 * Redacts personal data and secrets from a recent real event before showing or
 * sending it through the creation flow's simulation step.
 */
export function redactSampleEvent<T>(input: T): T {
  const walk = (value: unknown, key = ''): unknown => {
    if (SENSITIVE_KEY_PATTERN.test(key) && value !== null && value !== undefined && value !== '') {
      if (Array.isArray(value)) return value.map(() => '[REDACTED]');
      if (typeof value === 'object') return '[REDACTED]';
      return '[REDACTED]';
    }
    if (typeof value === 'string') return redactString(value);
    if (Array.isArray(value)) return value.map((item) => walk(item, key));
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
        out[entryKey] = walk(entryValue, entryKey);
      }
      return out;
    }
    return value;
  };
  return walk(input) as T;
}
