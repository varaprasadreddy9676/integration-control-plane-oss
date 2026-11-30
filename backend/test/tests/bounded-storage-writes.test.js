'use strict';

const mockCollections = {
  event_audit: { insertOne: jest.fn().mockResolvedValue({ insertedId: 'audit-id' }) },
  failed_deliveries: { insertOne: jest.fn().mockResolvedValue({ insertedId: 'dlq-id' }) },
};
const mockDb = { collection: jest.fn((name) => mockCollections[name]) };

jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(async () => mockDb), toObjectId: jest.fn((value) => value || null) }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/utils/runtime', () => ({ uuidv4: jest.fn(() => '12345678-1234-1234-1234-1234567890ab') }));
jest.mock('../../src/data/helpers', () => ({
  useMongo: jest.fn(() => true),
  normalizeOrgId: jest.fn((value) => Number(value)),
  fallbackDisabledError: jest.fn(),
}));
jest.mock('../../src/stages/redaction', () => ({ redactForStorage: jest.fn(async (_org, _integration, doc) => ({ doc, applied: false })) }));

const { recordEventAudit } = require('../../src/data/event-audit');
const { createDLQEntry } = require('../../src/data/dlq');

describe('bounded event and DLQ body writes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCollections.event_audit.insertOne.mockResolvedValue({ insertedId: 'audit-id' });
    mockCollections.failed_deliveries.insertOne.mockResolvedValue({ insertedId: 'dlq-id' });
  });

  it.each(['event audit', 'DLQ'])('bounds a 20 MB body before the %s insert', async (store) => {
    const payload = 'large-payload!'.repeat((20 * 1024 * 1024) / 14);
    if (store === 'event audit') {
      await recordEventAudit({ orgId: 44, eventId: 'event-1', payload });
    } else {
      await createDLQEntry({ orgId: 44, direction: 'OUTBOUND', traceId: 'trace-1', payload });
    }

    const collection = store === 'event audit' ? mockCollections.event_audit : mockCollections.failed_deliveries;
    const written = collection.insertOne.mock.calls[0][0];
    expect(Buffer.byteLength(JSON.stringify(written))).toBeLessThan(12 * 1024 * 1024);
    expect(written.payload.truncated).toBe(true);
    expect(written.payload.originalBytes).toBeGreaterThan(19 * 1024 * 1024);
  });
});
