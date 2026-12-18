'use strict';

// Issue #20: an export reports what it wrote, and that is the number of rows in the file.

const { Writable } = require('stream');

const mockLogs = Array.from({ length: 7 }, (_, i) => ({
  id: `log-${i}`, createdAt: '2026-12-18T10:00:00.000Z', integrationName: 'Partner A', eventType: 'ORDER_SHIPPED',
  status: 'SUCCESS', responseStatus: 200, responseTimeMs: 10, attemptCount: 1, requestPayload: { n: i }, errorMessage: '',
}));

jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(), toObjectId: jest.fn(), ObjectId: class {} }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/data', () => ({
  streamLogsForExport: jest.fn(async (_orgId, _filters, onLog) => { for (const row of mockLogs) await onLog(row); return mockLogs.length; }),
  getIntegrationById: jest.fn().mockResolvedValue(null),
  getLogById: jest.fn(),
  probeLogsThreshold: jest.fn(),
}));
jest.mock('../../src/data/delivery-follow-ups', () => ({ getStats: jest.fn() }));
jest.mock('../../src/processor/retry-handler', () => ({ replayEvent: jest.fn() }));
jest.mock('../../src/middleware/audit', () => new Proxy({}, { get: () => (_req, _res, next) => next && next() }));

const { writeExport } = require('../../src/routes/logs');

const run = async (format) => {
  const chunks = [];
  const sink = new Writable({ write(chunk, _enc, cb) { chunks.push(chunk.toString()); cb(); } });
  const progress = jest.fn();
  const result = await writeExport({ job: { orgId: 7, format, filters: { status: 'SUCCESS' } }, openStream: () => sink, progress });
  return { text: chunks.join(''), result, progress };
};

describe('logs export', () => {
  it('CSV: the written count is the number of data rows in the file', async () => {
    const { text, result } = await run('csv');
    const rows = text.split('\r\n').filter(Boolean);
    expect(rows.length - 1).toBe(7); // minus the header
    expect(result).toEqual({ processedRecords: 7, totalRecords: 7 });
  });

  it('JSON: the written count is the number of objects in the file', async () => {
    const { text, result } = await run('json');
    expect(JSON.parse(text)).toHaveLength(7);
    expect(result.processedRecords).toBe(7);
  });

  it('the job runs the same predicate as the list: it hands the filters to the same query', async () => {
    const data = require('../../src/data');
    await run('csv');
    expect(data.streamLogsForExport).toHaveBeenLastCalledWith(7, { status: 'SUCCESS' }, expect.any(Function), expect.anything());
  });
});
