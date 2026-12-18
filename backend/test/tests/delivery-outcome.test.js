'use strict';

// Issue #19: the three layers, derived from what a writer or an old log row says.

const { deriveOutcomes, outcomeFields, normaliseLogRow, recipientOutcomeFromFollowUp, hl7AckCodeOf } = require('../../src/utils/delivery-outcome');

describe('deriveOutcomes', () => {
  it.each([
    ['plain HTTP accepted', { status: 'SUCCESS', responseStatus: 200 }, { gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'http', httpStatus: 200 } }],
    ['plain HTTP rejected', { status: 'FAILED', responseStatus: 422 }, { gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'http', httpStatus: 422 } }],
    ['retrying after a 503', { status: 'RETRYING', responseStatus: 503 }, { gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'http', httpStatus: 503 } }],
    ['timeout: sent, answer lost', { status: 'RETRYING', errorCode: 'TIMEOUT' }, { gatewayOutcome: 'sent', partnerOutcome: 'unknown', partnerEvidence: { kind: 'http' } }],
    ['outcome unknown flag wins over a status', { status: 'FAILED', responseStatus: 500, outcomeUnknown: { at: 1 } }, { gatewayOutcome: 'sent', partnerOutcome: 'unknown', partnerEvidence: { kind: 'http' } }],
    ['connection refused: no answer', { status: 'FAILED', errorCode: 'NETWORK_ERROR' }, { gatewayOutcome: 'sent', partnerOutcome: 'no_answer', partnerEvidence: { kind: 'http' } }],
    ['invalid URL: never sent', { status: 'FAILED', errorCode: 'INVALID_URL' }, { gatewayOutcome: 'failed_before_send', partnerOutcome: 'not_applicable' }],
    ['signing failed: never sent', { status: 'FAILED', errorCode: 'SIGNING_FAILED' }, { gatewayOutcome: 'failed_before_send', partnerOutcome: 'not_applicable' }],
    ['held (paused integration)', { status: 'HELD', responseStatus: 202 }, { gatewayOutcome: 'held', partnerOutcome: 'not_applicable' }],
    ['held until conditions release it', { status: 'PENDING', errorMessage: 'Held until condition rules release this payload' }, { gatewayOutcome: 'held', partnerOutcome: 'not_applicable' }],
    ['skipped', { status: 'SKIPPED', responseStatus: 204 }, { gatewayOutcome: 'skipped', partnerOutcome: 'not_applicable' }],
    ['unfinished row says nothing yet', { status: 'PENDING' }, { gatewayOutcome: null, partnerOutcome: null }],
  ])('%s', (_name, doc, expected) => {
    expect(deriveOutcomes(doc)).toEqual(expected);
  });

  describe('HL7', () => {
    const hl7 = (extra) => ({ httpMethod: 'HL7_MLLP', ...extra });
    it('AA is accepted, with the ack code', () => {
      expect(deriveOutcomes(hl7({ status: 'SUCCESS', metadata: { hl7: { ackCode: 'AA' } } }))).toMatchObject({ gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AA' } });
    });
    it.each(['AE', 'AR'])('%s is rejected, with the ack code', (ackCode) => {
      expect(deriveOutcomes(hl7({ status: 'FAILED', errorCode: 'HL7_ACK_REJECTED', metadata: { hl7: { ackCode } } }))).toMatchObject({ partnerOutcome: 'rejected', partnerEvidence: { kind: 'hl7_ack', ackCode } });
    });
    it('reads the ack code from the stored acknowledgement when the metadata is gone', () => {
      expect(hl7AckCodeOf({ responseBody: 'MSH|^~\\&|A|B|C|D|2026||ACK|1|P|2.3\rMSA|AE|MSG-1\r' })).toBe('AE');
      expect(deriveOutcomes(hl7({ status: 'FAILED', responseBody: 'MSA|AE|MSG-1' })).partnerOutcome).toBe('rejected');
    });
    it('never reports an HTTP status', () => {
      expect(deriveOutcomes(hl7({ status: 'SUCCESS', responseStatus: 200, metadata: { hl7: { ackCode: 'AA' } } })).partnerEvidence).not.toHaveProperty('httpStatus');
    });
    it('no acknowledgement at all is no answer', () => {
      expect(deriveOutcomes(hl7({ status: 'FAILED', errorCode: 'NETWORK_ERROR' })).partnerOutcome).toBe('no_answer');
    });
  });

  describe('communication adapters', () => {
    it('accepted, with the adapter message id, and no HTTP status', () => {
      const result = deriveOutcomes({ httpMethod: 'COMMUNICATION', direction: 'COMMUNICATION', status: 'SUCCESS', messageId: 'msg-1', responseStatus: 200 });
      expect(result).toEqual({ gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'adapter', adapterCode: 'msg-1' } });
    });
    it('rejected, with the adapter error code', () => {
      expect(deriveOutcomes({ httpMethod: 'COMMUNICATION', status: 'FAILED', errorCode: 'COMMUNICATION_ERROR' })).toMatchObject({ partnerOutcome: 'rejected', partnerEvidence: { kind: 'adapter', adapterCode: 'COMMUNICATION_ERROR' } });
    });
  });
});

describe('outcomeFields', () => {
  it('what the writer set wins over what is derived', () => {
    expect(outcomeFields({ status: 'FAILED', responseStatus: 500, gatewayOutcome: 'sent', partnerOutcome: 'unknown', partnerEvidence: { kind: 'http' } })).toEqual({ gatewayOutcome: 'sent', partnerOutcome: 'unknown', partnerEvidence: { kind: 'http' } });
  });
  it('writes nothing for an unfinished row', () => {
    expect(outcomeFields({ status: 'PENDING' })).toEqual({});
  });
  it('keeps a recipient outcome', () => {
    expect(outcomeFields({ status: 'SUCCESS', responseStatus: 200, recipientOutcome: 'confirmed' })).toMatchObject({ recipientOutcome: 'confirmed' });
  });
});

describe('recipientOutcomeFromFollowUp', () => {
  it.each([
    ['DELIVERED', true, 'confirmed'],
    ['read', true, 'confirmed'],
    ['EXPIRED', true, 'not_confirmed'],
    ['NOT_TRACKED', true, 'unavailable'],
    ['DELIVERED', false, null],
    ['IN_PROGRESS', false, null],
  ])('%s, done=%s → %s', (status, done, expected) => {
    expect(recipientOutcomeFromFollowUp(status, done)).toBe(expected);
  });
});

describe('counts: delivered means the partner accepted it', () => {
  const rows = [
    { status: 'SUCCESS', responseStatus: 200 },
    { status: 'SUCCESS', responseStatus: 204 },
    { status: 'FAILED', responseStatus: 500 },
    { status: 'FAILED', responseStatus: 404 },
    { status: 'RETRYING', responseStatus: 503 },
    { status: 'ABANDONED', responseStatus: 502 },
    { status: 'HELD', responseStatus: 202 },
    { status: 'SKIPPED', responseStatus: 204 },
    { status: 'SUCCESS', httpMethod: 'HL7_MLLP', responseStatus: 200, metadata: { hl7: { ackCode: 'AA' } } },
    { status: 'FAILED', httpMethod: 'HL7_MLLP', responseStatus: 422, metadata: { hl7: { ackCode: 'AE' } } },
  ];

  it('status SUCCESS is exactly partnerOutcome accepted, so the existing status counts are the partner-accepted counts', () => {
    for (const row of rows) {
      const accepted = normaliseLogRow(row).partnerOutcome === 'accepted';
      expect(accepted).toBe(row.status === 'SUCCESS');
    }
  });

  it('plain HTTP traffic keeps its status and its HTTP code unchanged', () => {
    for (const row of rows.slice(0, 6)) {
      expect(normaliseLogRow(row)).toMatchObject({ status: row.status, responseStatus: row.responseStatus });
    }
  });

  it('held and HL7 no longer produce an HTTP code', () => {
    for (const row of rows.slice(6)) expect(normaliseLogRow(row).responseStatus).toBeNull();
  });
});
