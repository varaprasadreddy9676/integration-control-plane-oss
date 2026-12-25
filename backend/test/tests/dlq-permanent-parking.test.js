'use strict';

// Permanent failures are parked in the DLQ for a person; temporary ones retry.
const mockInserted = [];
jest.mock('../../src/mongodb', () => ({
  getDbSafe: async () => ({ collection: () => ({ insertOne: async (doc) => { mockInserted.push(doc); return { insertedId: 'x' }; } }) }),
  toObjectId: (v) => v,
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { createDLQEntry, isPermanentFailure } = require('../../src/data/dlq');

const failure = (error, extra = {}) => ({ traceId: 't', orgId: 1, integrationConfigId: 'i', direction: 'OUTBOUND', payload: {}, error, ...extra });

describe('DLQ parking of permanent failures', () => {
  beforeEach(() => { mockInserted.length = 0; });

  it.each([
    [{ statusCode: 400 }, true],
    [{ statusCode: 404 }, true],
    [{ statusCode: 422 }, true],
    [{ statusCode: 401 }, false],
    [{ statusCode: 403 }, false],
    [{ statusCode: 408 }, false],
    [{ statusCode: 429 }, false],
    [{ statusCode: 503 }, false],
    [{ statusCode: 200, code: 'RESPONSE_RULE_PERMANENT' }, true],
    [{ statusCode: 400, code: 'RESPONSE_RULE_RETRY' }, false],
    [{ code: 'CIRCUIT_OPEN', statusCode: 503 }, false],
    [{ message: 'network' }, false],
  ])('%j permanent=%s', (error, expected) => {
    expect(isPermanentFailure({ error })).toBe(expected);
  });

  it('an explicit permanent flag wins', () => {
    expect(isPermanentFailure({ permanent: true, error: { statusCode: 503 } })).toBe(true);
    expect(isPermanentFailure({ permanent: false, error: { statusCode: 400 } })).toBe(false);
  });

  it('parks a permanent failure with its reason and no retry time', async () => {
    await createDLQEntry(failure({ message: 'Template not approved', statusCode: 400, code: 'CLIENT_ERROR' }));
    expect(mockInserted[0]).toEqual(expect.objectContaining({ nextRetryAt: null, permanentFailure: true, parkedReason: 'Template not approved', status: 'pending' }));
  });

  it('parks a failure whose answer was lost: no retry time, and a person can still retry it', async () => {
    await createDLQEntry(failure({ message: 'ACK timed out', statusCode: 504, code: 'HL7_ACK_TIMEOUT' }, { outcomeUnknown: true }));
    expect(mockInserted[0]).toEqual(expect.objectContaining({ status: 'abandoned', nextRetryAt: null, resolutionMethod: 'outcome_unknown', permanentFailure: false }));
    expect(mockInserted[0]).not.toHaveProperty('destinationReview');
  });

  it('gives a temporary failure a retry time', async () => {
    await createDLQEntry(failure({ message: 'Server error', statusCode: 503, code: 'SERVER_ERROR' }));
    expect(mockInserted[0].permanentFailure).toBe(false);
    expect(mockInserted[0].nextRetryAt).toBeInstanceOf(Date);
  });
});
