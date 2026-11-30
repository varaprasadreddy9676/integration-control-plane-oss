'use strict';

/**
 * Watchfulness: is an integration quietly broken?
 *
 * The classifier reads one aggregated row per integration and answers with a
 * word the list can show. These tests fix the thresholds that matter: a busy
 * integration that stops is silent long before a weekly one is, and a dead
 * credential is named as such instead of being averaged into a failure rate.
 */

const { classifyHealth, buildHealthPipeline, WINDOW_DAYS, RECENT_HOURS } = require('../../src/data/integration-health');

const now = new Date('2026-11-28T12:00:00.000Z');
const hoursAgo = (hours) => new Date(now.getTime() - hours * 36e5).toISOString();

const row = (overrides = {}) => ({
  _id: 'int-1',
  attempts7d: 10,
  failures7d: 0,
  attempts24h: 2,
  failures24h: 0,
  lastAttemptAt: hoursAgo(1),
  lastSuccessAt: hoursAgo(1),
  lastStatus: 'SUCCESS',
  lastResponseStatus: 200,
  ...overrides,
});

describe('classifyHealth', () => {
  it('calls an integration that never delivered "never", not broken', () => {
    const health = classifyHealth(null, { now });

    expect(health).toMatchObject({ status: 'never', attempts7d: 0, lastAttemptAt: null });
  });

  it('leaves a healthy integration alone', () => {
    expect(classifyHealth(row(), { now })).toMatchObject({ status: 'ok', silenceHours: 1, reason: null });
  });

  it('flags an integration whose recent attempts mostly fail', () => {
    const health = classifyHealth(row({ attempts24h: 4, failures24h: 3, lastStatus: 'FAILED' }), { now });

    expect(health.status).toBe('failing');
    expect(health.reason).toBe('3 of 4 attempts in the last 24 hours failed.');
  });

  it('does not call two failures out of five failing', () => {
    expect(classifyHealth(row({ attempts24h: 5, failures24h: 2 }), { now }).status).toBe('ok');
  });

  it('names a dead credential as auth-broken, not a generic failure', () => {
    const health = classifyHealth(
      row({ attempts24h: 3, failures24h: 3, lastStatus: 'FAILED', lastResponseStatus: 401 }),
      { now }
    );

    expect(health.status).toBe('auth-broken');
    expect(health.reason).toMatch(/HTTP 401/);
  });

  it('flags a busy integration that stopped', () => {
    // 10 attempts in the week: a usual gap of ~17 hours, so two days of silence
    // is far beyond what its own cadence explains.
    const health = classifyHealth(row({ lastAttemptAt: hoursAgo(120), lastSuccessAt: hoursAgo(120) }), { now });

    expect(health.status).toBe('silent');
    expect(health.silenceHours).toBe(120);
    expect(health.reason).toMatch(/usual gap/);
  });

  it('does not flag a weekly integration for one quiet day', () => {
    const health = classifyHealth(
      row({ attempts7d: 2, attempts24h: 0, failures24h: 0, lastAttemptAt: hoursAgo(72), lastSuccessAt: hoursAgo(72) }),
      { now }
    );

    expect(health.status).toBe('ok');
  });

  it('keeps a two-day floor even for a very busy integration', () => {
    const health = classifyHealth(
      row({ attempts7d: 70, attempts24h: 9, lastAttemptAt: hoursAgo(30), lastSuccessAt: hoursAgo(30) }),
      { now }
    );

    expect(health.status).toBe('ok');
  });

  it('never asks for silence when there was only one attempt all week', () => {
    const health = classifyHealth(
      row({ attempts7d: 1, attempts24h: 0, lastAttemptAt: hoursAgo(100), lastSuccessAt: hoursAgo(100) }),
      { now }
    );

    expect(health.status).toBe('ok');
  });
});

describe('buildHealthPipeline', () => {
  const pipeline = buildHealthPipeline(33, now);

  it('bounds the window and ignores rows with no integration', () => {
    const match = pipeline[0].$match;

    expect(match.orgId).toBe(33);
    expect(match.integrationConfigId).toEqual({ $ne: null });
    expect(match.startedAt.$gte).toEqual(new Date(now.getTime() - WINDOW_DAYS * 24 * 36e5));
  });

  it('keeps only indexed fields, so the read never loads a log document', () => {
    expect(pipeline[1]).toEqual({ $project: { _id: 0, integrationConfigId: 1, status: 1, startedAt: 1 } });
  });

  it('groups to one row per integration with both windows', () => {
    const group = pipeline[3].$group;

    expect(group._id).toBe('$integrationConfigId');
    for (const field of ['attempts7d', 'failures7d', 'attempts24h', 'failures24h', 'lastAttemptAt', 'lastSuccessAt', 'lastStatus']) {
      expect(group[field]).toBeDefined();
    }
    expect(group.attempts24h.$sum.$cond[0].$gte[1]).toEqual(new Date(now.getTime() - RECENT_HOURS * 36e5));
  });

  it('sorts before the group so "last" means the latest', () => {
    expect(pipeline[2]).toEqual({ $sort: { startedAt: 1 } });
  });
});

describe('integrationHealth', () => {
  const {
    integrationHealth,
    QUERY_MAX_TIME_MS,
    __resetHealthCache,
  } = require('../../src/data/integration-health');
  const mongodb = require('../../src/mongodb');

  const fakeCollection = (rows, lastDoc) => {
    const aggregate = jest.fn(() => ({ toArray: async () => rows.map((row) => ({ ...row })) }));
    const findOne = jest.fn(async () => lastDoc);
    return { aggregate, findOne };
  };

  beforeEach(() => __resetHealthCache());
  afterEach(() => jest.restoreAllMocks());

  it('bounds the aggregate and fetches the last status only for integrations that failed', async () => {
    const collection = fakeCollection(
      [
        { _id: 'int-ok', attempts7d: 10, failures7d: 0, attempts24h: 2, failures24h: 0, lastAttemptAt: now },
        { _id: 'int-bad', attempts7d: 10, failures7d: 3, attempts24h: 3, failures24h: 3, lastAttemptAt: now },
      ],
      { responseStatus: 401 }
    );
    jest.spyOn(mongodb, 'getDbSafe').mockResolvedValue({ collection: () => collection });

    const rows = await integrationHealth(33, { now });

    expect(collection.aggregate.mock.calls[0][1]).toEqual({ maxTimeMS: QUERY_MAX_TIME_MS });
    expect(collection.findOne).toHaveBeenCalledTimes(1);
    expect(collection.findOne.mock.calls[0][0]).toEqual({ orgId: 33, integrationConfigId: 'int-bad' });
    expect(rows.find((row) => row.integrationId === 'int-bad').status).toBe('auth-broken');
    expect(rows.find((row) => row.integrationId === 'int-ok').status).toBe('ok');
  });

  it('answers a second visit from the cache', async () => {
    const collection = fakeCollection([], null);
    jest.spyOn(mongodb, 'getDbSafe').mockResolvedValue({ collection: () => collection });

    await integrationHealth(33, { now });
    await integrationHealth(33, { now });

    expect(collection.aggregate).toHaveBeenCalledTimes(1);
  });
});
