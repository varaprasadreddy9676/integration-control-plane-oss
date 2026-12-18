'use strict';

// Issue #20: the status set is applied by the server before pagination, so matches that are
// only on page 3 of the unfiltered list appear on page 1 of the filtered one.

const mockRows = [];
const mockCollection = {
  aggregate: jest.fn((pipeline) => ({
    toArray: async () => {
      let rows = [...mockRows];
      for (const stage of pipeline) {
        if (stage.$match) {
          const { status } = stage.$match;
          if (status) rows = rows.filter((row) => (status.$in ? status.$in.includes(row.status) : row.status === status));
        } else if (stage.$sort) rows.sort((a, b) => b.createdAt - a.createdAt);
        else if (stage.$skip !== undefined) rows = rows.slice(stage.$skip);
        else if (stage.$limit !== undefined) rows = rows.slice(0, stage.$limit);
      }
      return rows;
    },
  })),
  countDocuments: jest.fn(async (query) => {
    const { status } = query;
    return mockRows.filter((row) => !status || (status.$in ? status.$in.includes(row.status) : row.status === status)).length;
  }),
};

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({
  ObjectId: class {},
  getDbSafe: jest.fn(async () => ({ collection: () => mockCollection })),
  toObjectId: jest.fn(() => null),
}));
jest.mock('../../src/data/helpers', () => ({
  useMongo: jest.fn(() => true),
  normalizeOrgId: jest.fn((orgId) => Number(orgId)),
  buildOrgScopeQuery: jest.fn((orgId) => ({ orgId })),
  addOrgScope: jest.fn((query, orgId) => ({ ...query, orgId: Number(orgId) })),
  fallbackDisabledError: jest.fn(),
  mapLogFromMongo: jest.fn((value) => value),
  mapIntegrationFromMongo: jest.fn((value) => value),
}));

const { getLogsPage, buildLogsQuery } = require('../../src/data/logs');

describe('status filter reaches the query', () => {
  it('a set of statuses is one $in', () => {
    expect(buildLogsQuery(7, { status: 'PENDING,RETRYING' }).status).toEqual({ $in: ['PENDING', 'RETRYING'] });
  });
  it('the console\'s Pending alias is the same set', () => {
    expect(buildLogsQuery(7, { status: 'PENDING_OR_RETRYING' }).status).toEqual({ $in: ['PENDING', 'RETRYING'] });
  });
  it('FAILED still includes ABANDONED, as the counts do', () => {
    expect(buildLogsQuery(7, { status: 'FAILED' }).status).toEqual({ $in: ['FAILED', 'ABANDONED'] });
  });
  it('one status is not wrapped', () => {
    expect(buildLogsQuery(7, { status: 'success' }).status).toBe('SUCCESS');
  });
});

describe('getLogsPage with the Pending filter', () => {
  beforeEach(() => {
    mockRows.length = 0;
    // 45 deliveries, newest first. Only the three oldest are pending or retrying: with 15 per
    // page they are on page 3 of the unfiltered list.
    for (let i = 0; i < 45; i += 1) {
      const pending = i >= 42;
      mockRows.push({ id: `log-${i}`, status: pending ? (i === 43 ? 'RETRYING' : 'PENDING') : 'SUCCESS', createdAt: new Date(2026, 11, 18, 0, 0, 45 - i) });
    }
  });

  it('unfiltered, page 1 has none of them (they are on page 3)', async () => {
    const page = await getLogsPage(7, { page: 1, limit: 15 });
    expect(page.data.filter((row) => row.status !== 'SUCCESS')).toHaveLength(0);
  });

  it('with the Pending filter, the matches from page 3 are on page 1, and the total counts them', async () => {
    const page = await getLogsPage(7, { status: 'PENDING_OR_RETRYING', page: 1, limit: 15 });
    expect(page.data.map((row) => row.id).sort()).toEqual(['log-42', 'log-43', 'log-44']);
    expect(page.pagination.total).toBe(3);
    expect(page.total).toBe(3);
  });

  it('the match comes before the skip and limit in the pipeline', async () => {
    await getLogsPage(7, { status: 'PENDING,RETRYING', page: 2, limit: 15 });
    const pipeline = mockCollection.aggregate.mock.calls.at(-1)[0];
    const order = pipeline.map((stage) => Object.keys(stage)[0]);
    expect(order.indexOf('$match')).toBeLessThan(order.indexOf('$skip'));
    expect(pipeline[order.indexOf('$match')].$match.status).toEqual({ $in: ['PENDING', 'RETRYING'] });
  });

  it('the response says which filters it applied and what it counted', async () => {
    const page = await getLogsPage(7, { status: 'PENDING_OR_RETRYING', page: 1, limit: 15 });
    expect(page).toMatchObject({ unit: 'destination_deliveries', appliedFilters: { statuses: ['PENDING', 'RETRYING'], grouping: 'destination' } });
    expect(typeof page.asOf).toBe('string');
  });
});
