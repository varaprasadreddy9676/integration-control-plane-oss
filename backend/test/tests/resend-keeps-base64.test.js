'use strict';

/**
 * A stored copy that is sent again must hold the data, never the
 * "[BASE64_REDACTED: N chars]" placeholder that keeps display copies small.
 */

process.env.MONGODB_URI = 'mongodb://stand-in/test';
const inserted = [];
const updates = [];
const rows = { held_outbound_deliveries: [] };
const collection = (name) => ({
  insertOne: jest.fn(async (doc) => { inserted.push({ name, doc }); return { insertedId: 'id-1' }; }),
  updateOne: jest.fn(async (query, update) => { updates.push({ name, query, update }); return { matchedCount: 1, modifiedCount: 1 }; }),
  findOne: jest.fn(async (query) => (rows[name] || []).find((row) => !query._id || row._id === query._id) || null),
  find: jest.fn(() => ({ sort: () => ({ limit: () => ({ toArray: async () => rows[name] || [] }), toArray: async () => rows[name] || [] }), limit: () => ({ toArray: async () => rows[name] || [] }), toArray: async () => rows[name] || [] })),
  findOneAndUpdate: jest.fn(async () => ({ value: null })),
  countDocuments: jest.fn(async () => 0),
});

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection })),
  getDb: jest.fn(() => ({ collection })),
  toObjectId: (id) => id,
  ObjectId: require('mongodb').ObjectId,
  isConnected: () => true,
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/stages/redaction', () => ({ redactForStorage: jest.fn(async (_org, _id, doc) => ({ doc })) }));
const mockDeliver = jest.fn(async () => ({ status: 'SUCCESS' }));
jest.mock('../../src/processor/delivery-engine', () => ({ deliverToIntegration: (...args) => mockDeliver(...args) }));

const { redactBase64 } = require('../../src/utils/payload-sanitizer');
const { hasUnsafeReplayValue } = require('../../src/utils/replay-payload-safety');

const file = Buffer.alloc(2000, 7).toString('base64');
const message = { readingId: 'r1', raw: { data: file }, photo: `data:image/png;base64,${file}` };

beforeEach(() => { inserted.length = 0; updates.length = 0; rows.held_outbound_deliveries = []; mockDeliver.mockClear(); });

it('never judges a stripped copy safe to send again', () => {
  expect(hasUnsafeReplayValue(redactBase64({ raw: message.raw }))).toBe(true);
  expect(hasUnsafeReplayValue(redactBase64({ photo: message.photo }))).toBe(true);
  expect(hasUnsafeReplayValue(message)).toBe(false);
});

it('keeps the data in a dead letter, which is what a retry sends', async () => {
  const { createDLQEntry } = require('../../src/data/dlq');
  await createDLQEntry({ traceId: 't', messageId: 'm', integrationConfigId: 'i', orgId: 1, direction: 'OUTBOUND', payload: message, error: { message: 'down' } });
  const stored = inserted.find((entry) => entry.name === 'failed_deliveries').doc;
  expect(stored.payload.raw.data).toBe(file);
});

it('keeps the data in a held delivery, which is sent when released', async () => {
  const { createHeldOutboundDelivery } = require('../../src/data/held-outbound-deliveries');
  await createHeldOutboundDelivery({ orgId: 1, integrationConfigId: 'i', eventType: 'E', targetUrl: 'https://x.test', httpMethod: 'POST', payload: message, originalPayload: message });
  const stored = inserted.find((entry) => entry.name === 'held_outbound_deliveries').doc;
  expect(stored.payload.raw.data).toBe(file);
  expect(stored.originalPayload.photo).toBe(message.photo);
});

it('keeps the data in the original message of a delivery log, which a retry sends', async () => {
  const { recordLog } = require('../../src/data/logs');
  await recordLog(1, { traceId: 't', integrationConfigId: 'i', direction: 'OUTBOUND', status: 'FAILED', eventType: 'E', originalPayload: message, requestPayload: message, targetUrl: 'https://x.test', httpMethod: 'POST' });
  const stored = inserted.find((entry) => entry.name === 'execution_logs').doc;
  expect(stored.originalPayload.raw.data).toBe(file);
  // The copy shown in the console stays small.
  expect(stored.request.body.raw.data).toMatch(/^\[BASE64_REDACTED/);
});

describe('a message held before the fix', () => {
  it('is not sent with the placeholder, and says why', async () => {
    const held = require('../../src/data/held-outbound-deliveries');
    rows.held_outbound_deliveries = [{
      _id: 'h1', status: 'HELD', orgId: 1, eventType: 'E', integrationConfigId: 'i', createdAt: new Date(),
      payload: redactBase64(message), originalPayload: redactBase64(message),
      subject: { subjectType: 'P', data: { id: '1' } },
      conditionConfig: { releaseRules: [{ eventTypes: ['GO'], matchKeys: ['id'] }] },
    }];

    const result = await held.releaseHeldDeliveriesByMatch(1, {
      eventType: 'GO', integration: { id: 'i' }, subject: { subjectType: 'P', data: { id: '1' } },
      conditionConfig: rows.held_outbound_deliveries[0].conditionConfig,
    });

    expect(result.matchedCount).toBe(1);
    expect(result.failedCount).toBe(1);
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(updates.at(-1).update.$set.lastReleaseError).toMatch(/Send it again/);
  });
});

describe('a step replay that falls back to the audit copy', () => {
  it('refuses when that copy was stripped', async () => {
    const store = require('../../src/stages/store');
    store.runs.getRun = jest.fn(async () => ({ integrationId: 'i', deliveryId: 'h1', stage: { id: 's', definitionHash: 'd' } }));
    store.definitions.getDefinition = jest.fn(async () => ({ name: 'n', hook: 'after_delivery', effect: 'observe', runner: { type: 'script', config: { code: 'return 1;' } } }));
    rows.execution_logs = [{ _id: 'h1', orgId: 1, eventId: 'e', requestPayload: { truncated: true, originalBytes: 9, sha256: 'x' } }];
    rows.event_audit = [{ orgId: 1, eventId: 'e', payload: redactBase64(message) }];
    const { replayRun } = require('../../src/stages/replay');

    await expect(replayRun(1, 'run-1', { reason: 'try again' }, { loadIntegration: async () => ({ id: 'i', stages: [] }) }))
      .rejects.toMatchObject({ code: 'REPLAY_REDACTED' });
  });
});
