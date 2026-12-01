'use strict';

const organizations = new Map();
const users = new Map();
const integrations = [];
const lookups = [];
const mockData = {
  createOrganization: jest.fn(async (org) => {
    const saved = { ...org, orgId: 42 };
    organizations.set(org.code, saved);
    return saved;
  }),
  getUserByEmail: jest.fn(async (email) => users.get(email) || null),
  createUser: jest.fn(async (user) => {
    const saved = { ...user, _id: { toString: () => 'demo-user' } };
    users.set(user.email, saved);
    return saved;
  }),
  listIntegrations: jest.fn(async (orgId) => integrations.filter((row) => row.orgId === orgId)),
  addIntegration: jest.fn(async (orgId, row) => {
    const saved = { ...row, id: `int-${integrations.length + 1}`, orgId };
    integrations.push(saved);
    return saved;
  }),
  listLookups: jest.fn(async (orgId) => lookups.filter((row) => row.orgId === orgId)),
  addLookup: jest.fn(async (orgId, row) => { lookups.push({ ...row, orgId }); }),
};

jest.mock('../../src/data', () => mockData);
jest.mock('../../src/data/event-sources', () => ({ enqueuePushEvent: jest.fn() }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));

const seed = require('../../src/scripts/seed-demo-org');
const bcrypt = require('bcryptjs');

beforeEach(() => {
  organizations.clear(); users.clear(); integrations.length = 0; lookups.length = 0;
  jest.clearAllMocks();
});

describe('demo organization seed', () => {
  test('is idempotent for organization, viewer, integrations, and lookup data', async () => {
    const db = { collection: jest.fn(() => ({ findOne: jest.fn(async ({ code }) => organizations.get(code) || null) })) };
    for (let pass = 0; pass < 2; pass += 1) {
      const org = await seed.seedOrganization(db);
      await seed.seedViewer(org.orgId);
      await seed.seedIntegrations(org.orgId);
      await seed.seedLookup(org.orgId);
    }
    expect(mockData.createOrganization).toHaveBeenCalledTimes(1);
    expect(mockData.createUser).toHaveBeenCalledTimes(1);
    expect(integrations).toHaveLength(seed.examples.length);
    expect(lookups).toHaveLength(1);
  });

  test('only creates viewer with the configured email and an unusable random password', async () => {
    const viewer = await seed.seedViewer(42);
    expect(viewer.role).toBe('VIEWER');
    expect(viewer.isActive).toBe(true);
    expect(viewer.orgId).toBe(42);
    expect(viewer.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    const stored = mockData.createUser.mock.calls[0][0];
    expect(stored.email).toBe(seed.EMAIL);
    expect(stored.passwordHash).not.toContain('demo');
    expect(await bcrypt.compare('any-known-password', stored.passwordHash)).toBe(false);
  });

  test('refuses to modify a same-email user from another role or organization', async () => {
    users.set(seed.EMAIL, { email: seed.EMAIL, role: 'SUPER_ADMIN', orgId: null });
    await expect(seed.seedViewer(42)).rejects.toThrow('refusing to modify it');
    expect(mockData.createUser).not.toHaveBeenCalled();
  });

  test('creates integrations only for the requested organization and only to demo.invalid', async () => {
    await seed.seedIntegrations(42);
    expect(integrations.every((row) => row.orgId === 42 && row.targetUrl.startsWith('http://demo.invalid/'))).toBe(true);
    expect(mockData.addIntegration).toHaveBeenCalledTimes(seed.examples.length);
  });
});
