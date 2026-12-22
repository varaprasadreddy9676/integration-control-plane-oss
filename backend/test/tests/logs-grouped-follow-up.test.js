'use strict';

/**
 * The delivery list is grouped by message, and that query names every field it
 * returns, so the follow-up outcome has to be named too or it never reaches the list.
 */

describe('grouped delivery list carries the follow-up outcome', () => {
  let getLogsPageGroupedByMessage;
  let mockCollection;

  beforeEach(() => {
    jest.resetModules();
    mockCollection = { aggregate: jest.fn() };
    jest.doMock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
    jest.doMock('../../src/mongodb', () => ({
      getDbSafe: jest.fn().mockResolvedValue({ collection: () => mockCollection }),
      toObjectId: jest.fn(() => null),
      ObjectId: class {},
    }));
    jest.doMock('../../src/data/helpers', () => ({
      useMongo: jest.fn(() => true),
      normalizeOrgId: jest.fn((orgId) => Number(orgId)),
      buildOrgScopeQuery: jest.fn((orgId) => ({ orgId })),
      addOrgScope: jest.fn((query, orgId) => ({ ...query, orgId: Number(orgId) })),
      fallbackDisabledError: jest.fn(),
      mapLogFromMongo: jest.fn((value) => value),
      mapIntegrationFromMongo: jest.fn((value) => value),
    }));
    jest.doMock('../../src/utils/index-hints', () => ({ applyCursorHint: (cursor) => cursor }));
    ({ getLogsPageGroupedByMessage } = require('../../src/data/logs'));
  });

  const followUp = { status: 'READ', done: true, checks: 3, readAt: new Date('2026-10-22T10:00:40Z') };

  it('asks for the latest attempt’s follow-up and returns it on the row', async () => {
    mockCollection.aggregate.mockReturnValue({
      toArray: async () => [{ data: [{ _id: 'm1', docId: 'log1', status: 'SUCCESS', totalAttempts: 1, followUp }], totalCount: [{ total: 1 }] }],
    });

    const page = await getLogsPageGroupedByMessage(145, {});

    const pipeline = mockCollection.aggregate.mock.calls[0][0];
    const group = pipeline.find((stage) => stage.$group).$group;
    expect(group.followUp).toEqual({ $first: '$followUp' });
    expect(page.data[0].followUp).toEqual(followUp);
  });

  it('counts every send of a message, not just its delivery rows', async () => {
    // One delivery retried five times is one row; the list must say 5 attempts, as the record does.
    mockCollection.aggregate.mockReturnValue({
      toArray: async () => [{ data: [{ _id: 'm1', docId: 'log1', status: 'FAILED', totalAttempts: 5 }], totalCount: [{ total: 1 }] }],
    });

    const page = await getLogsPageGroupedByMessage(145, {});

    const group = mockCollection.aggregate.mock.calls[0][0].find((stage) => stage.$group).$group;
    expect(group.totalAttempts).toEqual({ $sum: { $max: [1, { $ifNull: ['$attemptCount', 1] }] } });
    expect(page.data[0].attemptCount).toBe(5);
  });

  it('keeps the latest destination and outcome layers together on a message row', async () => {
    const fields = { actionName: 'Dispatch', gatewayOutcome: 'sent', partnerOutcome: 'rejected',
      partnerEvidence: { kind: 'http', httpStatus: 503 }, recipientOutcome: 'unavailable' };
    mockCollection.aggregate.mockReturnValue({
      toArray: async () => [{ data: [{ _id: 'order', ...fields }], totalCount: [{ total: 1 }] }],
    });
    const page = await getLogsPageGroupedByMessage(1, {});
    const group = mockCollection.aggregate.mock.calls[0][0].find(stage => stage.$group).$group;
    for (const key of Object.keys(fields)) expect(group[key]).toEqual({ $first: '$' + key });
    expect(page.data[0]).toMatchObject(fields);
  });

  it('reads only the pending retry for this delivery and organization', async () => {
    const { getLogById } = require('../../src/data/logs');
    const nextRetryAt = new Date('2026-01-02T10:00:00Z');
    mockCollection.findOne = jest.fn().mockResolvedValueOnce({ integrationRevision: 7 }).mockResolvedValueOnce({ nextRetryAt });
    mockCollection.find = () => ({ sort: () => ({ toArray: async () => [] }) });
    const log = await getLogById(1, 'order', { includeSchedule: true });
    expect(mockCollection.findOne).toHaveBeenCalledWith(
      { orgId: 1, executionLogId: 'order', status: 'pending', nextRetryAt: { $ne: null } },
      expect.objectContaining({ projection: { nextRetryAt: 1 } })
    );
    expect(log).toMatchObject({ integrationRevision: 7, nextRetryAt });
  });

  it('shows when an automatic retry becomes due without inventing a scheduled send', async () => {
    const { getLogById } = require('../../src/data/logs');
    mockCollection.findOne = jest.fn().mockResolvedValueOnce({
      status: 'RETRYING', shouldRetry: true, attemptCount: 2, lastAttemptAt: new Date('2026-01-02T10:00:00Z'),
    }).mockResolvedValue(null);
    mockCollection.find = () => ({ sort: () => ({ toArray: async () => [] }) });
    const log = await getLogById(1, 'order', { includeSchedule: true });
    expect(log.nextRetryAt).toEqual(new Date('2026-01-02T10:00:20Z'));
  });

  it('is null for a delivery that is not followed up', async () => {
    mockCollection.aggregate.mockReturnValue({
      toArray: async () => [{ data: [{ _id: 'm2', docId: 'log2', status: 'SUCCESS', totalAttempts: 1 }], totalCount: [{ total: 1 }] }],
    });
    const page = await getLogsPageGroupedByMessage(145, {});
    expect(page.data[0].followUp).toBeNull();
  });
});
