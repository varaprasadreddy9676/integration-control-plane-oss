'use strict';

/**
 * Three layers of what happened to a delivery, instead of one made-up HTTP code (issue #19).
 *
 *   gatewayOutcome    what this gateway did:   sent | held | skipped | failed_before_send
 *   partnerOutcome    what the partner said:   accepted | rejected | no_answer | unknown | not_applicable
 *   partnerEvidence   how we know:             { kind: 'http'|'hl7_ack'|'adapter', httpStatus?, ackCode?, adapterCode?, raw? }
 *   recipientOutcome  whether the person got it (from follow-up checks): confirmed | not_confirmed | unavailable
 *
 * `responseStatus` on a log is for a real HTTP answer only; it is null for everything else.
 * Writers set the layers they know. `outcomeFields(payload)` fills in the rest from the status,
 * the protocol and the error code, and is what the backfill uses for logs written before this.
 */

const GATEWAY = ['sent', 'held', 'skipped', 'failed_before_send'];
const PARTNER = ['accepted', 'rejected', 'no_answer', 'unknown', 'not_applicable'];
const RECIPIENT = ['confirmed', 'not_confirmed', 'unavailable'];

const HL7_ACCEPTED = new Set(['AA', 'CA']);
const HL7_REJECTED = new Set(['AE', 'AR', 'CE', 'CR']);

// Errors that happen before anything is handed to the partner.
const BEFORE_SEND_CODES = new Set([
  'INVALID_URL', 'SIGNING_FAILED', 'TRANSFORMATION_ERROR', 'TRANSFORM_ERROR', 'CIRCUIT_OPEN', 'RATE_LIMITED',
  'VALIDATION_ERROR', 'HL7_CONFIG_ERROR', 'HL7_VALIDATION_ERROR', 'MISSING_CREDENTIALS',
]);
// The HL7 message was written and no readable acknowledgement came back.
const HL7_LOST_ACK_CODES = new Set(['HL7_ACK_TIMEOUT', 'HL7_CONNECTION_CLOSED', 'HL7_ACK_PARSE_ERROR']);
// The request went out and the answer was lost.
const UNKNOWN_CODES = new Set(['TIMEOUT', 'ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE', 'OUTCOME_UNKNOWN', ...HL7_LOST_ACK_CODES]);

const isHttpStatus = (value) => Number.isFinite(value) && value >= 100 && value <= 599;
const ackFamily = (code) => (HL7_ACCEPTED.has(code) ? 'accepted' : HL7_REJECTED.has(code) ? 'rejected' : null);

const hl7AckCodeOf = (doc) => {
  const fromMeta = doc && doc.metadata && doc.metadata.hl7 && doc.metadata.hl7.ackCode;
  if (fromMeta) return String(fromMeta).toUpperCase();
  const raw = typeof (doc && doc.responseBody) === 'string' ? doc.responseBody : '';
  const match = raw.match(/(?:^|[\r\n])MSA\|([A-Z]{2})\|/);
  return match ? match[1] : null;
};

const protocolOf = (doc) => {
  const method = String((doc && (doc.httpMethod || (doc.request && doc.request.method))) || '').toUpperCase();
  if (method === 'HL7_MLLP') return 'hl7';
  if (method === 'COMMUNICATION' || (doc && doc.direction === 'COMMUNICATION')) return 'adapter';
  return 'http';
};

/** The layers a log row has, given what the writer set and what can be read from the row. */
function deriveOutcomes(doc = {}) {
  const status = String(doc.status || '').toUpperCase();
  const errorCode = String(doc.errorCode || (doc.error && doc.error.code) || '').toUpperCase();
  const protocol = protocolOf(doc);

  if (status === 'HELD') return { gatewayOutcome: 'held', partnerOutcome: 'not_applicable' };
  if (status === 'SKIPPED') return { gatewayOutcome: 'skipped', partnerOutcome: 'not_applicable' };
  if (status === 'PENDING' && /held until|queued while/i.test(String(doc.errorMessage || ''))) {
    return { gatewayOutcome: 'held', partnerOutcome: 'not_applicable' };
  }
  if (status === 'PENDING') return { gatewayOutcome: null, partnerOutcome: null };

  if (BEFORE_SEND_CODES.has(errorCode)) return { gatewayOutcome: 'failed_before_send', partnerOutcome: 'not_applicable' };

  if (protocol === 'hl7') {
    const ackCode = hl7AckCodeOf(doc);
    const family = ackFamily(ackCode) || (status === 'SUCCESS' ? 'accepted' : errorCode === 'HL7_ACK_REJECTED' ? 'rejected' : null);
    const partnerOutcome = family || (UNKNOWN_CODES.has(errorCode) ? 'unknown' : 'no_answer');
    return {
      gatewayOutcome: 'sent',
      partnerOutcome,
      partnerEvidence: { kind: 'hl7_ack', ...(ackCode ? { ackCode } : {}), ...(doc.responseBody ? { raw: doc.responseBody } : {}) },
    };
  }

  if (protocol === 'adapter') {
    const partnerOutcome = status === 'SUCCESS' ? 'accepted' : status === 'FAILED' || status === 'ABANDONED' || status === 'RETRYING' ? 'rejected' : null;
    return {
      gatewayOutcome: 'sent',
      partnerOutcome,
      partnerEvidence: { kind: 'adapter', ...(doc.messageId ? { adapterCode: String(doc.messageId) } : errorCode ? { adapterCode: errorCode } : {}) },
    };
  }

  // HTTP.
  const httpStatus = isHttpStatus(doc.responseStatus) ? doc.responseStatus : null;
  if (status === 'SUCCESS') {
    // A later write that carries no HTTP answer must not replace the evidence an earlier one stored.
    return { gatewayOutcome: 'sent', partnerOutcome: 'accepted', ...(httpStatus ? { partnerEvidence: { kind: 'http', httpStatus } } : {}) };
  }
  // A lost answer outranks a status: older writers stored 500 for a timeout.
  if (doc.outcomeUnknown || UNKNOWN_CODES.has(errorCode)) {
    return { gatewayOutcome: 'sent', partnerOutcome: 'unknown', partnerEvidence: { kind: 'http' } };
  }
  if (httpStatus) {
    return { gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'http', httpStatus } };
  }
  if (status === 'FAILED' || status === 'ABANDONED' || status === 'RETRYING') {
    return { gatewayOutcome: 'sent', partnerOutcome: 'no_answer', partnerEvidence: { kind: 'http' } };
  }
  return { gatewayOutcome: null, partnerOutcome: null };
}

/** Only the fields to write: what the writer set wins, the rest is derived. Nothing is invented for an unfinished row. */
function outcomeFields(doc = {}) {
  const derived = deriveOutcomes(doc);
  const out = {};
  const gateway = doc.gatewayOutcome || derived.gatewayOutcome;
  const partner = doc.partnerOutcome || derived.partnerOutcome;
  if (gateway) out.gatewayOutcome = gateway;
  if (partner) out.partnerOutcome = partner;
  const evidence = doc.partnerEvidence || derived.partnerEvidence;
  if (evidence) out.partnerEvidence = evidence;
  if (doc.recipientOutcome) out.recipientOutcome = doc.recipientOutcome;
  return out;
}

/**
 * The recipient layer from a finished follow-up check. While the check is still running there is
 * nothing to say (null). The status word is the script's own: a confirming word means confirmed,
 * "not tracked" or "unknown" means we cannot tell, and any other final word means not confirmed.
 */
function recipientOutcomeFromFollowUp(deliveryStatus, done) {
  if (!done) return null;
  const value = String(deliveryStatus || '').toUpperCase();
  if (['DELIVERED', 'CONFIRMED', 'READ', 'COMPLETED', 'OK'].includes(value)) return 'confirmed';
  if (['NOT_TRACKED', 'UNKNOWN', 'ERROR', 'UNAVAILABLE', 'PENDING', ''].includes(value)) return 'unavailable';
  return 'not_confirmed';
}

/**
 * A log row ready to store: the three layers filled in, and `responseStatus` kept only when the
 * partner really answered over HTTP. Held, skipped, HL7, adapters and lost answers get null.
 */
function normaliseLogRow(row = {}) {
  const layers = outcomeFields(row);
  const evidence = layers.partnerEvidence;
  const realHttp = evidence && evidence.kind === 'http' && isHttpStatus(evidence.httpStatus) && ['accepted', 'rejected'].includes(layers.partnerOutcome);
  const hasLayers = Object.keys(layers).length > 0;
  return {
    ...row,
    ...layers,
    // An unfinished row keeps whatever the writer set; a finished one keeps only a real HTTP answer.
    responseStatus: !hasLayers || row.responseStatus === undefined ? row.responseStatus : realHttp ? evidence.httpStatus : null,
  };
}

/** The MongoDB condition for "the partner accepted it", with logs from before this change counted by status. */
const ACCEPTED_FILTER = { $or: [{ partnerOutcome: 'accepted' }, { partnerOutcome: { $exists: false }, status: 'SUCCESS' }] };

module.exports = {
  GATEWAY, PARTNER, RECIPIENT, ACCEPTED_FILTER, HL7_LOST_ACK_CODES,
  deriveOutcomes, outcomeFields, normaliseLogRow, recipientOutcomeFromFollowUp, hl7AckCodeOf, isHttpStatus,
};
