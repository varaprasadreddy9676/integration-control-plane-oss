'use strict';

// Issue #19: the backfill derives the three layers for existing logs; a rerun is a no-op.

const { backfillDeliveryOutcomes } = require('../../src/scripts/backfill-delivery-outcomes');

/** A tiny in-memory execution_logs: find().sort().limit().toArray() and bulkWrite of updateOne. */
const fakeDb = (docs) => {
  const rows = docs.map((doc) => ({ ...doc }));
  const matches = (doc, query) =>
    Object.entries(query).every(([key, cond]) => {
      if (cond && typeof cond === 'object' && '$exists' in cond) return (doc[key] !== undefined) === cond.$exists;
      if (cond && typeof cond === 'object' && '$gt' in cond) return doc[key] > cond.$gt;
      return doc[key] === cond;
    });
  const setPath = (doc, path, value) => {
    if (path === 'response.statusCode') { doc.response = { ...(doc.response || {}), statusCode: value }; return; }
    doc[path] = value;
  };
  const writes = [];
  const collection = {
    find: (query) => ({
      sort: () => ({ limit: (n) => ({ toArray: async () => rows.filter((doc) => matches(doc, query)).sort((a, b) => a._id - b._id).slice(0, n).map((doc) => ({ ...doc })) }) }),
    }),
    bulkWrite: async (ops) => {
      for (const { updateOne } of ops) {
        const doc = rows.find((row) => matches(row, updateOne.filter) && row._id === updateOne.filter._id);
        if (!doc) continue;
        writes.push(updateOne.update.$set);
        for (const [path, value] of Object.entries(updateOne.update.$set)) setPath(doc, path, value);
      }
    },
  };
  return { rows, writes, collection: () => collection };
};

const fixtures = () => [
  { _id: 1, status: 'SUCCESS', responseStatus: 200, httpMethod: 'POST' },
  { _id: 2, status: 'FAILED', responseStatus: 503, httpMethod: 'POST' },
  { _id: 3, status: 'HELD', responseStatus: 202 },
  { _id: 4, status: 'PENDING', responseStatus: 202, errorMessage: 'Held until condition rules release this payload' },
  { _id: 5, status: 'SKIPPED', responseStatus: 204 },
  { _id: 6, status: 'SUCCESS', responseStatus: 200, httpMethod: 'HL7_MLLP', metadata: { hl7: { ackCode: 'AA' } } },
  { _id: 7, status: 'FAILED', responseStatus: 422, httpMethod: 'HL7_MLLP', errorCode: 'HL7_ACK_REJECTED', metadata: { hl7: { ackCode: 'AE' } } },
  { _id: 8, status: 'SUCCESS', responseStatus: 200, httpMethod: 'COMMUNICATION', messageId: 'msg-1' },
  { _id: 9, status: 'RETRYING', responseStatus: 500, errorCode: 'TIMEOUT' },
  { _id: 10, status: 'PENDING' },
];
const quiet = { log: () => undefined, now: new Date('2026-12-18T00:00:00Z') };
const byId = (db, id) => db.rows.find((row) => row._id === id);

describe('backfillDeliveryOutcomes', () => {
  it('plain HTTP: derived, status untouched', async () => {
    const db = fakeDb(fixtures());
    await backfillDeliveryOutcomes(db, quiet);
    expect(byId(db, 1)).toMatchObject({ gatewayOutcome: 'sent', partnerOutcome: 'accepted', partnerEvidence: { kind: 'http', httpStatus: 200 }, responseStatus: 200 });
    expect(byId(db, 2)).toMatchObject({ gatewayOutcome: 'sent', partnerOutcome: 'rejected', partnerEvidence: { kind: 'http', httpStatus: 503 }, responseStatus: 503 });
    expect(byId(db, 1)).not.toHaveProperty('legacyResponseStatus');
  });

  it('held and skipped: no partner, and the made-up status is moved aside', async () => {
    const db = fakeDb(fixtures());
    await backfillDeliveryOutcomes(db, quiet);
    for (const id of [3, 4]) {
      expect(byId(db, id)).toMatchObject({ gatewayOutcome: 'held', partnerOutcome: 'not_applicable', responseStatus: null, legacyResponseStatus: 202 });
    }
    expect(byId(db, 5)).toMatchObject({ gatewayOutcome: 'skipped', partnerOutcome: 'not_applicable', responseStatus: null, legacyResponseStatus: 204 });
  });

  it('HL7: ack code decides, and 200 / 422 are no longer HTTP statuses', async () => {
    const db = fakeDb(fixtures());
    await backfillDeliveryOutcomes(db, quiet);
    expect(byId(db, 6)).toMatchObject({ partnerOutcome: 'accepted', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AA' }, responseStatus: null, legacyResponseStatus: 200 });
    expect(byId(db, 7)).toMatchObject({ partnerOutcome: 'rejected', partnerEvidence: { kind: 'hl7_ack', ackCode: 'AE' }, responseStatus: null, legacyResponseStatus: 422 });
  });

  it('adapters and lost answers', async () => {
    const db = fakeDb(fixtures());
    await backfillDeliveryOutcomes(db, quiet);
    expect(byId(db, 8)).toMatchObject({ partnerOutcome: 'accepted', partnerEvidence: { kind: 'adapter', adapterCode: 'msg-1' }, responseStatus: null });
    expect(byId(db, 9)).toMatchObject({ gatewayOutcome: 'sent', partnerOutcome: 'unknown', responseStatus: null, legacyResponseStatus: 500 });
  });

  it('an unfinished log gets no layers, but is marked so it is not read again', async () => {
    const db = fakeDb(fixtures());
    await backfillDeliveryOutcomes(db, quiet);
    expect(byId(db, 10)).not.toHaveProperty('gatewayOutcome');
    expect(byId(db, 10)).toHaveProperty('outcomeBackfilledAt');
  });

  it('a rerun changes nothing', async () => {
    const db = fakeDb(fixtures());
    await backfillDeliveryOutcomes(db, quiet);
    const after = JSON.stringify(db.rows);
    const writesBefore = db.writes.length;
    const second = await backfillDeliveryOutcomes(db, quiet);
    expect(second.scanned).toBe(0);
    expect(db.writes.length).toBe(writesBefore);
    expect(JSON.stringify(db.rows)).toBe(after);
  });

  it('batches, and still covers every log', async () => {
    const db = fakeDb(fixtures());
    const report = await backfillDeliveryOutcomes(db, { ...quiet, batchSize: 3 });
    expect(report.batches).toBe(4);
    expect(report.scanned).toBe(10);
    expect(db.rows.every((row) => row.outcomeBackfilledAt)).toBe(true);
  });

  it('a dry run writes nothing and reports what it would do', async () => {
    const db = fakeDb(fixtures());
    const report = await backfillDeliveryOutcomes(db, { ...quiet, dryRun: true });
    expect(db.writes).toHaveLength(0);
    expect(db.rows.some((row) => row.outcomeBackfilledAt)).toBe(false);
    expect(report).toMatchObject({ dryRun: true, scanned: 10, statusCleared: 7 });
  });
});
