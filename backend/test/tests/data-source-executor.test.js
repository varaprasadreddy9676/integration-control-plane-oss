'use strict';

const mockQuery = jest.fn();
const mockRelease = jest.fn();
jest.mock('../../src/config', () => ({ security: { demoMode: false } }));

jest.mock('../../src/db', () => ({
  getConnection: jest.fn(async () => ({
    query: mockQuery,
    release: mockRelease
  }))
}));

jest.mock('../../src/mongodb', () => ({
  getDb: jest.fn()
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn()
}));
const config = require('../../src/config');

describe('data-source-executor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockResolvedValue([[{ id: 1 }]]);
  });

  it('accepts MYSQL as an alias for SQL data sources', async () => {
    const { executeDataSource } = require('../../src/services/data-source-executor');

    const result = await executeDataSource(
      { type: 'MYSQL', query: 'SELECT id FROM users' },
      { orgId: 1, _id: 'job-1', name: 'Daily Job' }
    );

    expect(result).toEqual([{ id: 1 }]);
    expect(mockQuery).toHaveBeenCalledWith('SELECT id FROM users');
  });

  it("answers the demo's sample address inside the gateway, without a network call", async () => {
    process.env.DEMO_TARGET_ENABLED = 'true';
    try {
      const { executeDataSource } = require('../../src/services/data-source-executor');
      await expect(executeDataSource(
        { type: 'API', url: 'http://demo.invalid/demo-target/echo', method: 'POST' },
        { orgId: 1, _id: 'job-1', name: 'Daily Job' }
      )).resolves.toMatchObject({ ok: true, endpoint: 'echo' });
    } finally {
      delete process.env.DEMO_TARGET_ENABLED;
    }
  });

  it('rejects mutating SQL data-source queries by default', async () => {
    const { executeDataSource } = require('../../src/services/data-source-executor');

    await expect(
      executeDataSource(
        { type: 'SQL', query: 'UPDATE users SET isActive = 0' },
        { orgId: 1, _id: 'job-1', name: 'Daily Job' }
      )
    ).rejects.toThrow('SQL data sources only support read-only SELECT/WITH queries');

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('allows explicit unsafe SQL only when opted in', async () => {
    const { executeDataSource } = require('../../src/services/data-source-executor');

    await executeDataSource(
      { type: 'SQL', query: 'UPDATE users SET isActive = 0', allowUnsafeQuery: true },
      { orgId: 1, _id: 'job-1', name: 'Daily Job' }
    );

    expect(mockQuery).toHaveBeenCalledWith('UPDATE users SET isActive = 0');
  });

  it('refuses MongoDB aggregation without an explicit external URI', async () => {
    const { executeDataSource } = require('../../src/services/data-source-executor');
    await expect(executeDataSource(
      { type: 'MONGODB', collection: 'users', pipeline: [] },
      { orgId: 1, _id: 'job-1', name: 'Daily Job' }
    )).rejects.toThrow('MongoDB data sources require an explicit connectionString');
  });

  it('blocks external SQL connectors in demo mode before opening a connection', async () => {
    config.security.demoMode = true;
    try {
      const { executeDataSource } = require('../../src/services/data-source-executor');
      await expect(executeDataSource(
        { type: 'MYSQL', host: '169.254.169.254', query: 'SELECT 1' },
        { orgId: 1, _id: 'demo-job', name: 'Demo Job' }
      )).rejects.toThrow('External SQL connections are disabled in demo mode');
      expect(mockQuery).not.toHaveBeenCalled();
    } finally {
      config.security.demoMode = false;
    }
  });
});
