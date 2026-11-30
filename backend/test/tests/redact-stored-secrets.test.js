'use strict';

const { scanAndRedact, parseOptions, main } = require('../../src/scripts/redact-stored-secrets');

describe('redact stored secrets report', () => {
  it('defaults to dry-run and only supports JSON reports', () => {
    expect(parseOptions([])).toEqual({ apply: false, reportFormat: null });
    expect(parseOptions(['--report', 'json'])).toEqual({ apply: false, reportFormat: 'json' });
    expect(() => parseOptions(['--report', 'csv'])).toThrow('--report supports only json');
  });

  it('reports counts per collection without writing in dry-run mode', async () => {
    const row = { _id: 'log-1', integrationConfigId: 'integration-1', targetUrl: 'https://partner.test/?token=review-secret', request: { headers: { authorization: 'Bearer review-secret' } } };
    const updateOne = jest.fn();
    const db = {
      collection(name) {
        if (name === 'execution_logs') return { find: () => ({ batchSize() { return this; }, async *[Symbol.asyncIterator]() { yield row; } }), updateOne };
        if (name === 'integration_configs') return { findOne: async () => ({ outgoingAuthConfig: {} }) };
        throw new Error(`Unexpected collection ${name}`);
      },
    };

    const report = await scanAndRedact(db);
    expect(report).toMatchObject({ mode: 'dry-run', scanned: 1, changed: 1, updated: 0, collections: {
      execution_logs: { scanned: 1, changed: 1, updated: 0 }, integration_configs: { scanned: 1, matched: 1 },
    } });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('prints per-collection JSON counts and caches each integration lookup', async () => {
    const rows = [
      { _id: 'log-1', integrationConfigId: 'integration-1', targetUrl: 'https://partner.test/?token=review-secret' },
      { _id: 'log-2', integrationConfigId: 'integration-1', targetUrl: 'https://partner.test/?token=review-secret' },
    ];
    const findOne = jest.fn(async () => ({ outgoingAuthConfig: {} }));
    const db = {
      collection(name) {
        if (name === 'execution_logs') return { find: () => ({ batchSize() { return this; }, async *[Symbol.asyncIterator]() { yield* rows; } }), updateOne: jest.fn() };
        if (name === 'integration_configs') return { findOne };
        throw new Error(`Unexpected collection ${name}`);
      },
    };
    let output = '';
    class FakeClient {
      async connect() {}
      db() { return db; }
      async close() {}
    }

    const report = await main({ argv: ['--report', 'json'], MongoClientImpl: FakeClient, uri: 'mongodb://throwaway.invalid', database: 'test', write: (value) => { output += value; } });
    expect(JSON.parse(output)).toMatchObject({ mode: 'dry-run', collections: {
      execution_logs: { scanned: 2, changed: 2, updated: 0 }, integration_configs: { scanned: 1, matched: 1 },
    } });
    expect(report).toMatchObject({ scanned: 2, changed: 2, updated: 0 });
    expect(findOne).toHaveBeenCalledTimes(1);
  });
});
