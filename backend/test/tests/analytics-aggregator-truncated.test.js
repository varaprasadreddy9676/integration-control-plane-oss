'use strict';

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/data', () => ({ listLogMetricRows: jest.fn(), getDashboardSummary: jest.fn(async () => ({ successRate24h: 100 })) }));

const data = require('../../src/data');
const aggregator = require('../../src/services/analytics-aggregator');
const healthMonitor = require('../../src/services/health-monitor');

describe.each([true, false])('health figures with truncated=%s', (truncated) => {
  beforeEach(() => {
    aggregator.clearCache();
    data.listLogMetricRows.mockResolvedValue({ rows: [{ status: 'FAILED', eventType: 'E', integrationConfigId: 'i', createdAt: new Date() }], truncated });
  });

  it('say whether every delivery of the period was read', async () => {
    expect(await aggregator.getIntegrationMetrics(1)).toMatchObject({ truncated, summary: { total: 1 } });
    expect(await aggregator.getErrorTrends(1)).toMatchObject({ truncated, trends: [{ total: 1 }] });
    expect(await healthMonitor.getSystemHealth(1)).toMatchObject({ truncated });
    expect(await healthMonitor.getIntegrationHealthHistory(1)).toMatchObject({ truncated });
  });
});

describe('listLogMetricRows', () => {
  it('reads one row more than it returns, to know that there are more', async () => {
    jest.resetModules();
    let limit;
    let available;
    const cursor = { sort: () => cursor, limit: (value) => { limit = value; return cursor; }, toArray: async () => Array.from({ length: Math.min(limit, available) }, (_unused, n) => ({ _id: n, orgId: 1 })) };
    jest.doMock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => ({ find: () => cursor }) }), toObjectId: (id) => id }));
    jest.doMock('../../src/data/helpers', () => ({ ...jest.requireActual('../../src/data/helpers'), useMongo: () => true, mapLogFromMongo: (row) => row }));
    const { listLogMetricRows } = jest.requireActual('../../src/data/logs');
    available = 100001;
    let result = await listLogMetricRows(1);
    expect([result.rows.length, result.truncated]).toEqual([100000, true]);
    available = 100000;
    result = await listLogMetricRows(1);
    expect([result.rows.length, result.truncated]).toEqual([100000, false]);
  });
});
