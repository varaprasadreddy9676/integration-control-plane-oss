'use strict';

process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://mfa-test';

const mockDocs = { users: [], mfa_challenges: [] };
const mockCollections = new Map();

function getPath(doc, path) {
  return path.split('.').reduce((value, key) => value === undefined || value === null ? undefined : value[key], doc);
}

function same(left, right) {
  if (left && typeof left.toString === 'function' && right && typeof right.toString === 'function') return left.toString() === right.toString();
  return left === right;
}

function matches(doc, query) {
  const orMatches = !query.$or || query.$or.some((part) => matches(doc, part));
  return orMatches && Object.entries(query).filter(([path]) => path !== '$or').every(([path, expected]) => {
    const actual = getPath(doc, path);
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      if ('$exists' in expected) return expected.$exists === (actual !== undefined);
      if ('$lt' in expected) return actual !== undefined && actual < expected.$lt;
      if ('$gt' in expected) return actual !== undefined && actual > expected.$gt;
      return same(actual, expected);
    }
    if (Array.isArray(actual)) return actual.some((entry) => same(entry, expected));
    return same(actual, expected);
  });
}

function setPath(doc, path, value) {
  const parts = path.split('.');
  const last = parts.pop();
  const parent = parts.reduce((current, part) => (current[part] ||= {}), doc);
  parent[last] = value;
}

function update(doc, changes) {
  for (const [path, amount] of Object.entries(changes.$inc || {})) setPath(doc, path, Number(getPath(doc, path) || 0) + amount);
  for (const [path, value] of Object.entries(changes.$set || {})) setPath(doc, path, value);
  for (const [path, value] of Object.entries(changes.$unset || {})) {
    const parts = path.split('.');
    const last = parts.pop();
    const parent = getPath(doc, parts.join('.'));
    if (parent) delete parent[last];
  }
  for (const [path, value] of Object.entries(changes.$pull || {})) {
    const values = getPath(doc, path);
    if (Array.isArray(values)) setPath(doc, path, values.filter((entry) => !same(entry, value)));
  }
}

function mockCollection(name) {
  if (mockCollections.has(name)) return mockCollections.get(name);
  const result = {
    createIndex: jest.fn().mockResolvedValue('index'),
    insertOne: jest.fn(async (doc) => {
      const stored = { ...doc, _id: doc._id || `${name}-${mockDocs[name].length + 1}` };
      mockDocs[name].push(stored);
      return { insertedId: stored._id };
    }),
    findOne: jest.fn(async (query) => mockDocs[name].find((doc) => matches(doc, query)) || null),
    updateOne: jest.fn(async (query, changes) => {
      const doc = mockDocs[name].find((entry) => matches(entry, query));
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      update(doc, changes);
      return { matchedCount: 1, modifiedCount: 1 };
    }),
    deleteMany: jest.fn(async (query) => {
      const before = mockDocs[name].length;
      mockDocs[name] = mockDocs[name].filter((doc) => !matches(doc, query));
      return { deletedCount: before - mockDocs[name].length };
    }),
  };
  mockCollections.set(name, result);
  return result;
}

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: mockCollection })),
  toObjectId: jest.fn((id) => id),
}));

const secretCrypto = require('../../src/utils/secret-crypto');
const { base32Encode, totpCode, hash, createChallenge, findChallenge, useChallengeAttempt, verifyCode, startSetup, enable } = require('../../src/services/mfa');

const userId = 'user-mfa-1';
const baseUser = () => ({
  _id: userId,
  email: 'mfa@example.test',
  role: 'ORG_ADMIN',
  orgId: 1,
  isActive: true,
  mfa: { enabled: true, secretEnc: secretCrypto.encrypt(base32Encode(Buffer.from('12345678901234567890'))), backupCodeHashes: [], failures: 0, lockedUntil: null },
});

beforeEach(() => {
  mockDocs.users.length = 0;
  mockDocs.mfa_challenges.length = 0;
  mockCollections.clear();
  mockDocs.users.push(baseUser());
});

describe('MFA challenge and code service', () => {
  it('hashes challenges and expires them after five wrong attempts', async () => {
    const token = await createChallenge(userId, 'verify');
    expect(mockDocs.mfa_challenges[0].tokenHash).toBe(hash(token));
    expect(mockDocs.mfa_challenges[0].tokenHash).not.toBe(token);
    expect(await findChallenge(token, 'verify')).not.toBeNull();
    for (let i = 0; i < 5; i += 1) await useChallengeAttempt(mockDocs.mfa_challenges[0]);
    expect(await findChallenge(token, 'verify')).toBeNull();
  });

  it('rejects an expired challenge before checking a code', async () => {
    const token = await createChallenge(userId, 'verify');
    mockDocs.mfa_challenges[0].expiresAt = new Date(0);
    expect(await findChallenge(token, 'verify')).toBeNull();
  });

  it('uses a backup code atomically and refuses it a second time', async () => {
    const backupCode = 'ABCDEFG234';
    mockDocs.users[0].mfa.backupCodeHashes = [hash(backupCode)];
    await expect(verifyCode(userId, backupCode)).resolves.toMatchObject({ kind: 'backup' });
    await expect(verifyCode(userId, backupCode)).rejects.toMatchObject({ code: 'MFA_CODE_INVALID' });
  });

  it('locks code checks after ten wrong codes', async () => {
    for (let i = 0; i < 10; i += 1) {
      await expect(verifyCode(userId, '000000')).rejects.toMatchObject({ code: 'MFA_CODE_INVALID' });
    }
    await expect(verifyCode(userId, '000000')).rejects.toMatchObject({ code: 'MFA_LOCKED', statusCode: 429 });
  });

  it('creates a pending secret and enables it only with a valid TOTP', async () => {
    mockDocs.users[0].mfa = { enabled: false, failures: 0, lockedUntil: null };
    const setup = await startSetup(userId, mockDocs.users[0].email);
    const pending = mockDocs.users[0].mfa.pendingSecretEnc;
    const secret = secretCrypto.decrypt(pending);
    const result = await enable(userId, totpCode(secret), { passwordChangedAt: new Date(), keptSessionHash: null });
    expect(result.backupCodes).toHaveLength(10);
    expect(result.user.mfa.enabled).toBe(true);
    expect(result.user.mfa.pendingSecretEnc).toBeUndefined();
    expect(setup.otpauthUrl).toContain('otpauth://totp/');
  });
});

describe('an authenticator that is already on', () => {
  it('cannot be replaced by starting or finishing setup again', async () => {
    jest.resetModules();
    const updateOne = jest.fn();
    jest.doMock('../../src/mongodb', () => ({
      getDbSafe: async () => ({ collection: () => ({ findOne: async () => ({ _id: 'u1', mfa: { enabled: true, secretEnc: 'x', pendingSecretEnc: 'y' } }), updateOne }) }),
      toObjectId: (id) => id,
    }));
    jest.doMock('../../src/utils/secret-crypto', () => ({ describeKeySource: () => ({ source: 'configured' }), encrypt: (v) => v, decrypt: (v) => v }));
    const service = require('../../src/services/mfa');

    await expect(service.startSetup('u1', 'a@example.test')).rejects.toMatchObject({ code: 'MFA_ALREADY_ENABLED' });
    await expect(service.enable('u1', '123456')).rejects.toMatchObject({ code: 'MFA_ALREADY_ENABLED' });
    expect(updateOne).not.toHaveBeenCalled();
  });
});

describe('a sign-in challenge', () => {
  it('stores the user id itself, not the raw bytes an ObjectId also exposes', async () => {
    jest.resetModules();
    const { ObjectId } = require('mongodb');
    const insertOne = jest.fn();
    jest.doMock('../../src/mongodb', () => ({ getDbSafe: async () => ({ collection: () => ({ insertOne, createIndex: async () => {} }) }), toObjectId: (id) => id }));
    const service = require('../../src/services/mfa');
    const id = new ObjectId();

    await service.createChallenge(id, 'verify');

    expect(insertOne.mock.calls[0][0].userId).toBe(id);
  });
});
