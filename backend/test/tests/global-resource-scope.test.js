'use strict';

const mockCollections = {};
jest.mock('../../src/mongodb', () => ({ getDb: jest.fn(async () => ({ collection: (name) => mockCollections[name] })) }));
jest.mock('../../src/utils/secret-crypto', () => ({
  encrypt: (value) => `encrypted:${value}`,
  decrypt: (value) => value.replace('encrypted:', ''),
  describeKeySource: () => ({ source: 'configured' }),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const { getSecret, listSecrets } = require('../../src/services/gateway-secrets');
const { listProfiles, getProfile, updateProfile } = require('../../src/services/connection-profiles');

function cursor(rows) {
  return { sort: jest.fn(() => ({ toArray: async () => rows })) };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCollections.gateway_secrets = {
    findOne: jest.fn(async (query) => query.orgId === 84 ? { orgId: 84, encryptedValue: 'encrypted:scoped' } : null),
    find: jest.fn(() => cursor([{ orgId: 84, key: 'scoped' }])),
  };
  mockCollections.connection_profiles = {
    find: jest.fn(() => cursor([{ orgId: 84, slug: 'scoped' }])),
    findOne: jest.fn(async (query) => query.orgId === 84 ? { orgId: 84, slug: 'scoped' } : null),
    updateOne: jest.fn(async () => ({})),
  };
});

describe('global credentials and connection profiles', () => {
  it('does not fall back from a tenant secret lookup to a global secret', async () => {
    expect(await getSecret('shared', 84)).toBe('scoped');
    expect(mockCollections.gateway_secrets.findOne).toHaveBeenCalledTimes(1);
    expect(mockCollections.gateway_secrets.findOne).toHaveBeenCalledWith({ key: 'shared', orgId: 84 });
  });

  it('does not list global secrets with a tenant scope', async () => {
    await listSecrets(84);
    expect(mockCollections.gateway_secrets.find).toHaveBeenCalledWith({ orgId: 84 }, expect.anything());
  });

  it('does not list or resolve global profiles with a tenant scope', async () => {
    await listProfiles(84);
    await getProfile('shared', 84);
    expect(mockCollections.connection_profiles.find).toHaveBeenCalledWith({ orgId: 84 });
    expect(mockCollections.connection_profiles.findOne).toHaveBeenCalledWith({ slug: 'shared', orgId: 84 });
  });

  it('does not let a tenant move its profile into the global scope during update', async () => {
    await updateProfile('shared', { name: 'Changed', orgId: null }, 84);
    expect(mockCollections.connection_profiles.updateOne).toHaveBeenCalledWith(
      { slug: 'shared', orgId: 84 },
      { $set: expect.not.objectContaining({ orgId: null }) }
    );
  });

  it('supports an explicit global lookup for a privileged system path', async () => {
    mockCollections.gateway_secrets.findOne.mockImplementation(async (query) =>
      query.orgId === null ? { orgId: null, encryptedValue: 'encrypted:global' } : null);
    expect(await getSecret('shared', null, { includeGlobal: true })).toBe('global');
    expect(mockCollections.gateway_secrets.findOne).toHaveBeenCalledWith({ key: 'shared', orgId: null });
  });
});
