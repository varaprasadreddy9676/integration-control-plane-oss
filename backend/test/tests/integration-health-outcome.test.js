'use strict';

// Issue #19: the health view's "last HTTP status" is a real HTTP answer only.

const { lastResponseStatus } = require('../../src/data/integration-health');

const collectionWith = (doc) => ({ findOne: jest.fn().mockResolvedValue(doc) });

describe('lastResponseStatus', () => {
  it('a real HTTP answer is reported', async () => {
    expect(await lastResponseStatus(collectionWith({ responseStatus: 401, partnerEvidence: { kind: 'http', httpStatus: 401 } }), 1, 'i')).toBe(401);
  });
  it('an older log with no evidence field is still read', async () => {
    expect(await lastResponseStatus(collectionWith({ responseStatus: 503 }), 1, 'i')).toBe(503);
  });
  it('an HL7 acknowledgement is not an HTTP status', async () => {
    expect(await lastResponseStatus(collectionWith({ responseStatus: 422, partnerEvidence: { kind: 'hl7_ack', ackCode: 'AE' } }), 1, 'i')).toBeNull();
  });
  it('an adapter result is not an HTTP status', async () => {
    expect(await lastResponseStatus(collectionWith({ responseStatus: 200, partnerEvidence: { kind: 'adapter' } }), 1, 'i')).toBeNull();
  });
});
