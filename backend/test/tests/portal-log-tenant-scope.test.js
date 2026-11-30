'use strict';

const mockFind = jest.fn();
const mockDb = { collection: jest.fn(() => ({ find: mockFind })) };

jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(async () => mockDb) }));
jest.mock('../../src/data', () => ({}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const logsRouter = require('../../src/routes/logs');

const portalReq = (scope) => ({
  user: { isPortalSession: true, role: 'VIEWER' },
  portalScope: scope,
  orgId: 33,
});

describe('portal log integration scope', () => {
  beforeEach(() => jest.clearAllMocks());

  it('uses tag matches from the caller organization as allowed integration IDs', async () => {
    const toArray = jest.fn(async () => [{ _id: { toString: () => 'tag-int-1' } }]);
    mockFind.mockReturnValue({ toArray });
    const result = await logsRouter.applyPortalLogFilters(
      portalReq({ allowedIntegrationIds: [], allowedTags: ['clinical'], allowedViews: ['logs'] }),
      {}
    );
    expect(mockFind).toHaveBeenCalledWith(
      { orgId: 33, tags: { $in: ['clinical'] } },
      { projection: { _id: 1 } }
    );
    expect(result.portalAllowedIntegrationIds).toEqual(['tag-int-1']);
  });

  it('denies by default when a portal has no allowed IDs or matching tags', async () => {
    const result = await logsRouter.applyPortalLogFilters(
      portalReq({ allowedIntegrationIds: [], allowedTags: [], allowedViews: ['logs'] }),
      {}
    );
    expect(result.integrationConfigId).toBe('__portal_scope_blocked__');
  });

  it('honors explicit allowAll only when set true', async () => {
    const filters = { status: 'FAILED' };
    await expect(logsRouter.applyPortalLogFilters(
      portalReq({ allowAll: true, allowedIntegrationIds: [], allowedTags: [] }), filters
    )).resolves.toBe(filters);
  });
});
