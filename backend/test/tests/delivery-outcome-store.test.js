'use strict';

const mockExecutionLogsCollection = {
  find: jest.fn(),
  updateOne: jest.fn(),
  insertOne: jest.fn(),
};

const mockIntegrationConfigsCollection = {
  findOne: jest.fn(),
};

const mockDb = {
  collection: jest.fn((name) => {
    if (name === 'execution_logs') return mockExecutionLogsCollection;
    if (name === 'integration_configs') return mockIntegrationConfigsCollection;
    throw new Error(`Unexpected collection: ${name}`);
  }),
};

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
}));

jest.mock('../../src/mongodb', () => ({
  ObjectId: class ObjectId {},
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  toObjectId: jest.fn((value) => {
    if (typeof value === 'string' && value.startsWith('integration-')) return value;
    return null;
  }),
}));

jest.mock('../../src/data/helpers', () => ({
  useMongo: jest.fn(() => true),
  normalizeOrgId: jest.fn((orgId) => Number(orgId)),
  buildOrgScopeQuery: jest.fn(() => ({})),
  addOrgScope: jest.fn((query) => query),
  fallbackDisabledError: jest.fn(),
  mapLogFromMongo: jest.fn((value) => value),
  mapIntegrationFromMongo: jest.fn((value) => value),
}));

const { recordLog } = require('../../src/data/logs');

describe('recordLog stores the three outcome layers (issue #19)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockExecutionLogsCollection.find.mockReturnValue({ sort: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([]) });
    mockExecutionLogsCollection.updateOne.mockResolvedValue({ matchedCount: 1 });
    mockExecutionLogsCollection.insertOne.mockResolvedValue({ insertedId: 'new-doc-id' });
    mockIntegrationConfigsCollection.findOne.mockResolvedValue(null);
  });
  const inserted = () => mockExecutionLogsCollection.insertOne.mock.calls[0][0];

  it('a new held row: held, no partner, no HTTP status', async () => {
    await recordLog(812, { integrationConfigId: 'integration-1', status: 'HELD', responseStatus: 202, errorMessage: 'Queued while integration is held' });
    expect(inserted()).toMatchObject({ gatewayOutcome: 'held', partnerOutcome: 'not_applicable' });
    expect(inserted().responseStatus ?? null).toBeNull();
  });

  it('a new HTTP row: the real status and its evidence', async () => {
    await recordLog(812, { integrationConfigId: 'integration-1', status: 'SUCCESS', responseStatus: 201 });
    expect(inserted()).toMatchObject({ responseStatus: 201, gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'http', httpStatus: 201 } });
  });

  it('a new HL7 row from any writer: ack evidence, no HTTP status', async () => {
    await recordLog(812, { integrationConfigId: 'integration-1', status: 'FAILED', httpMethod: 'HL7_MLLP', responseStatus: 422, errorCode: 'HL7_ACK_REJECTED', metadata: { hl7: { ackCode: 'AR' } } });
    expect(inserted()).toMatchObject({ gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AR' } });
    expect(inserted().responseStatus ?? null).toBeNull();
  });

  it('an update of an existing row writes the layers too', async () => {
    mockExecutionLogsCollection.find.mockReturnValue({ sort: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([{ _id: 'doc-1' }]) });
    await recordLog(812, { id: 'trace-1', traceId: 'trace-1', integrationConfigId: 'integration-1', status: 'FAILED', responseStatus: 429 });
    expect(mockExecutionLogsCollection.updateOne.mock.calls[0][1].$set).toMatchObject({ responseStatus: 429, gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'http', httpStatus: 429 } });
  });

  it('a closing update with no answer in it does not blank the stored HTTP evidence', async () => {
    mockExecutionLogsCollection.find.mockReturnValue({ sort: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([{ _id: 'doc-1' }]) });
    await recordLog(812, { id: 'trace-1', traceId: 'trace-1', integrationConfigId: 'integration-1', status: 'SUCCESS' });
    const set = mockExecutionLogsCollection.updateOne.mock.calls[0][1].$set;
    expect(set).toMatchObject({ gatewayOutcome: 'sent', partnerOutcome: 'accepted' });
    expect(set).not.toHaveProperty('partnerEvidence');
  });
});
