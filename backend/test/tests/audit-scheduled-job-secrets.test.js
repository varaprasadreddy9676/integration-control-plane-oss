'use strict';

const mockLog = jest.fn(async () => {});
jest.mock('../../src/services/audit-logger', () => ({ ...jest.requireActual('../../src/services/audit-logger'), log: mockLog, logAudit: mockLog }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(async () => ({ collection: () => ({ insertOne: mockLog }) })), toObjectId: (id) => id }));

const { auditScheduledJob } = require('../../src/middleware/audit');

const job = { name: 'Nightly', active: true, outgoingAuthType: 'BEARER', outgoingAuthConfig: { token: 'top-secret-token' }, dataSource: { type: 'SQL', password: 'db-secret' } };
const req = { user: { id: 'u1' }, orgId: 1, headers: {}, query: {}, socket: {} };

it.each([
  ['updated', [{ before: job, after: { ...job, name: 'New' } }]],
  ['deleted', [job]],
  ['paused', [job]],
  ['resumed', [job]],
])('keeps credentials out of the audit entry when a job is %s', async (action, args) => {
  mockLog.mockClear();
  await auditScheduledJob[action](req, 'job-1', ...args);
  const written = JSON.stringify(mockLog.mock.calls);
  expect(written).toContain('Nightly');
  expect(written).not.toMatch(/top-secret-token|db-secret/);
});
