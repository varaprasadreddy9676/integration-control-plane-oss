'use strict';

const { encrypt, decrypt } = require('../../src/utils/secret-crypto');
const providers = require('../../src/services/sso-providers');

function database() {
  const rows = [];
  const audits = [];
  return {
    rows, audits,
    collection(name) {
      if (name === 'admin_audit') return { insertOne: async (doc) => audits.push(doc) };
      return {
        find: () => ({ toArray: async () => rows }),
        findOne: async ({ _id }) => rows.find((row) => row._id === _id) || null,
        replaceOne: async ({ _id }, doc) => { const index = rows.findIndex((row) => row._id === _id); if (index < 0) rows.push(doc); else rows[index] = doc; },
        deleteOne: async ({ _id }) => { const index = rows.findIndex((row) => row._id === _id); if (index < 0) return { deletedCount: 0 }; rows.splice(index, 1); return { deletedCount: 1 }; },
      };
    },
  };
}

describe('sign-in provider storage', () => {
  it('encrypts client secrets at rest, masks them in API results, and retains them when saving the mask', async () => {
    const db = database();
    const created = await providers.save(db, { type: 'google', label: 'Continue with Google', clientId: 'client', clientSecret: 'private', enabled: true }, null, { id: 'admin', role: 'SUPER_ADMIN' });
    expect(created.clientSecret).toBe(providers.MASK);
    expect(created).not.toHaveProperty('directoryId');
    expect(db.rows[0].clientSecret).not.toContain('private');
    expect(decrypt(db.rows[0].clientSecret.slice(7))).toBe('private');
    const updated = await providers.save(db, { ...created, label: 'Google sign-in', clientSecret: providers.MASK }, created.id, { id: 'admin', role: 'SUPER_ADMIN' });
    expect(updated.clientSecret).toBe(providers.MASK);
    expect(decrypt(db.rows[0].clientSecret.slice(7))).toBe('private');
    expect(db.audits).toHaveLength(2);
  });

  it('lists environment OIDC as read-only and editable providers in order', async () => {
    const db = database();
    await providers.save(db, { type: 'github', label: 'Continue with GitHub', clientId: 'git', clientSecret: 'secret', order: 3 }, null, { id: 'admin' });
    const rows = await providers.list(db, { id: 'environment', type: 'oidc', label: 'Continue with legacy', issuerUrl: 'https://issuer.example', clientId: 'env', clientSecret: 'secret', enabled: true, order: -1 });
    expect(rows.map((row) => row.id)).toEqual(['environment', expect.any(String)]);
    expect(rows[0]).toMatchObject({ readOnly: true, clientSecret: providers.MASK });
  });

  it('refuses SUPER_ADMIN auto-join and invalid domain rules', async () => {
    const db = database();
    await expect(providers.save(db, { type: 'google', clientId: 'client', clientSecret: 'secret', autoJoinRules: [{ domain: 'example.com', orgId: 4, role: 'SUPER_ADMIN' }] }, null, {})).rejects.toThrow(/non-super-admin/);
    // ADMIN reaches every organization, so a domain rule must not grant it either.
    await expect(providers.save(db, { type: 'google', clientId: 'client', clientSecret: 'secret', autoJoinRules: [{ domain: 'example.com', orgId: 4, role: 'ADMIN' }] }, null, {})).rejects.toThrow(/non-super-admin/);
    await expect(providers.save(db, { type: 'google', clientId: 'client', clientSecret: 'secret', allowedDomains: ['bad domain'] }, null, {})).rejects.toThrow(/valid email domains/);
  });

  it('stores a Microsoft provider by directory ID, a field the global tenantId guard lets through', async () => {
    // The auth middleware refuses any request body with a tenantId field; the Microsoft form once sent one and
    // could never be saved.
    const auth = require('../../src/middleware/auth');
    const body = { type: 'microsoft', label: 'Continue with Microsoft', directoryId: '11111111-1111-4111-8111-111111111111', clientId: 'client', clientSecret: 'secret' };
    const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
    await auth({ body, query: {}, headers: {}, header: () => undefined, ip: '127.0.0.1', connection: {} }, res, () => {});
    expect(res.json).not.toHaveBeenCalledWith(expect.objectContaining({ code: 'TENANT_ID_NOT_ALLOWED' }));
    const db = database();
    const saved = await providers.save(db, body, null, { id: 'admin', role: 'SUPER_ADMIN' });
    expect(saved.issuerUrl).toBe('https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0');
    expect(saved.directoryId).toBe('11111111-1111-4111-8111-111111111111');
  });
});
