/**
 * HL7 message parsing, redaction, and separate transport/ACK outcome formatting (#35, #19).
 * Never surfaces fictional HTTP 200 / 422 status codes for HL7 MLLP deliveries.
 */

export interface ParsedHl7Segment {
  name: string;
  raw: string;
  fields: string[];
}

export interface ParsedHl7Message {
  raw: string;
  segments: ParsedHl7Segment[];
  messageType: string | null;
  messageControlId: string | null;
  version: string | null;
  ackCode: string | null;
  ackMessageControlId: string | null;
  ackReason: string | null;
}

export interface Hl7OutcomeSummary {
  transportResult: string;
  transportTone: 'success' | 'warning' | 'error' | 'neutral';
  ackResult: string;
  ackTone: 'success' | 'warning' | 'error' | 'neutral';
  messageControlId: string | null;
}

function stripMllpFraming(raw: string): string {
  const vt = String.fromCharCode(0x0b);
  const fs = String.fromCharCode(0x1c);
  const withoutStart = raw.startsWith(vt) ? raw.slice(1) : raw;
  if (withoutStart.endsWith(`${fs}\r`)) return withoutStart.slice(0, -2);
  return withoutStart.endsWith(fs) ? withoutStart.slice(0, -1) : withoutStart;
}

export function parseHl7Message(rawValue: unknown): ParsedHl7Message | null {
  const raw =
    typeof rawValue === 'string'
      ? rawValue.trim()
      : rawValue && typeof rawValue === 'object'
        ? String((rawValue as Record<string, unknown>).rawHl7 || (rawValue as Record<string, unknown>).hl7 || (rawValue as Record<string, unknown>).message || '').trim()
        : '';
  if (!raw) return null;

  const normalized = stripMllpFraming(raw).replace(/\r?\n/g, '\r').trim();
  if (!normalized.startsWith('MSH')) return null;

  const sep = normalized[3] || '|';
  const segments = normalized
    .split('\r')
    .filter(Boolean)
    .map((segmentRaw) => {
      const parts = segmentRaw.split(sep);
      return {
        name: parts[0] || '',
        raw: segmentRaw,
        fields: parts.slice(1),
      };
    });
  const msh = segments.find((s) => s.name === 'MSH');
  const msa = segments.find((s) => s.name === 'MSA');

  return {
    raw: normalized,
    segments,
    messageType: msh?.fields[7] || null,
    messageControlId: msh?.fields[8] || null,
    version: msh?.fields[10] || null,
    ackCode: msa?.fields[0] || null,
    ackMessageControlId: msa?.fields[1] || null,
    ackReason: msa?.fields[2] || null,
  };
}

/**
 * Redacts personally identifiable PID fields (identifiers, name, DOB, address,
 * phone, SSN/account numbers) while preserving MSH/MSA control ids and structure.
 */
const REDACTED_PID_INDICES = new Set([2, 3, 4, 5, 6, 10, 11, 12, 13, 17, 18, 19]);
const REDACTED_NK1_INDICES = new Set([1, 3, 4, 5]);
const REDACTED_IN1_INDICES = new Set([15, 16, 18, 19, 35]);

export function redactHl7RawMessage(rawValue: unknown): string {
  const parsed = parseHl7Message(rawValue);
  if (!parsed) return typeof rawValue === 'string' ? rawValue : '';

  const sep = parsed.raw[3] || '|';
  return parsed.segments
    .map((segment) => {
      const redactIndices =
        segment.name === 'PID'
          ? REDACTED_PID_INDICES
          : segment.name === 'NK1'
            ? REDACTED_NK1_INDICES
            : segment.name === 'IN1'
              ? REDACTED_IN1_INDICES
              : null;
      if (!redactIndices) return segment.raw;
      const fields = segment.fields.map((val, idx) => (val && redactIndices.has(idx) ? '[REDACTED]' : val));
      return [segment.name, ...fields].join(sep);
    })
    .join('\r');
}

/**
 * Produces separate transport and ACK outcomes without ever turning an HL7
 * acknowledgement into a fictional HTTP 200 or 422 code.
 */
export function describeHl7Outcome(input: {
  status?: string | null;
  errorMessage?: string | null;
  responseStatus?: number | null;
  metadata?: Record<string, any> | null;
  parsedRequest?: ParsedHl7Message | null;
  parsedResponse?: ParsedHl7Message | null;
}): Hl7OutcomeSummary {
  const hl7Meta = input.metadata?.hl7 || {};
  const ackCode = String(hl7Meta.ackCode || input.parsedResponse?.ackCode || '').toUpperCase() || null;
  const accepted =
    hl7Meta.accepted !== undefined
      ? Boolean(hl7Meta.accepted)
      : ackCode
        ? ['AA', 'CA'].includes(ackCode)
        : null;
  const errorLower = String(input.errorMessage || '').toLowerCase();
  const messageControlId = hl7Meta.messageControlId || input.parsedRequest?.messageControlId || null;

  let transportResult = 'Sent over MLLP';
  let transportTone: Hl7OutcomeSummary['transportTone'] = 'neutral';

  if (errorLower.includes('tls') || errorLower.includes('certificate')) {
    transportResult = 'TLS or certificate failure';
    transportTone = 'error';
  } else if (errorLower.includes('connect') || errorLower.includes('socket') || errorLower.includes('econn')) {
    transportResult = 'MLLP connection failed';
    transportTone = 'error';
  } else if (errorLower.includes('ack timed out') || errorLower.includes('ack timeout')) {
    transportResult = 'Sent over MLLP (ACK timed out)';
    transportTone = 'warning';
  } else if (ackCode || accepted === true) {
    transportResult = 'Delivered over MLLP';
    transportTone = 'success';
  } else if (String(input.status || '').toUpperCase() === 'FAILED') {
    transportResult = 'Transport failed';
    transportTone = 'error';
  } else if (!input.status) {
    transportResult = 'Not sent yet';
    transportTone = 'neutral';
  }

  let ackResult = 'No ACK captured';
  let ackTone: Hl7OutcomeSummary['ackTone'] = 'neutral';
  if (ackCode === 'AA' || ackCode === 'CA') {
    ackResult = `${ackCode} · Accepted`;
    ackTone = 'success';
  } else if (ackCode === 'AE' || ackCode === 'CE') {
    ackResult = `${ackCode} · Application error`;
    ackTone = 'error';
  } else if (ackCode === 'AR' || ackCode === 'CR') {
    ackResult = `${ackCode} · Rejected`;
    ackTone = 'error';
  } else if (ackCode) {
    ackResult = `${ackCode} · Received`;
    ackTone = 'warning';
  } else if (errorLower.includes('ack timed out') || errorLower.includes('ack timeout')) {
    ackResult = 'ACK timeout (outcome unknown)';
    ackTone = 'warning';
  }

  return { transportResult, transportTone, ackResult, ackTone, messageControlId };
}
