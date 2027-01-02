'use strict';

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');

const mockUser = { _id: { toString: () => 'u1' }, email: 'a@example.test', role: 'ORG_USER', orgId: 1, isActive: true };
const mockSettings = { mfaRequiredFor: 'off', mfaOnByDefault: true };
const mockOptOut = jest.fn(async () => { mockUser.mfaOptOut = true; });

jest.mock('../../src/config', () => ({ security: { jwtSecret: 'test-secret', jwtExpiresIn: '12h' }, sending: {} }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(async () => ({})), toObjectId: (id) => id }));
jest.mock('../../src/services/instance-settings', () => ({ getEffectiveValues: jest.fn(async () => mockSettings) }));
jest.mock('../../src/services/mfa', () => {
  const real = jest.requireActual('../../src/services/mfa');
  return {
    ...real,
    status: (user, requiredFor) => ({ enabled: user.mfa?.enabled === true, required: requiredFor === 'everyone', available: true }),
    createChallenge: jest.fn(async (_id, purpose) => `${purpose}-token`),
    findChallenge: jest.fn(async (token, purpose) => (token === `${purpose}-token` ? { userId: 'u1' } : null)),
    consumeChallenge: jest.fn(async () => true),
    getUser: jest.fn(async () => mockUser),
    optOut: (...args) => mockOptOut(...args),
  };
});
jest.mock('../../src/data', () => ({ getUserByEmail: jest.fn(async () => mockUser), setUserLastLogin: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/services/audit-logger', () => ({ logAudit: jest.fn(async () => {}) }));
jest.mock('../../src/middleware/audit', () => ({ auditAuth: { login: jest.fn(() => jest.fn(async () => {})) }, auditAdmin: {} }));
jest.mock('../../src/middleware/rate-limit', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/rate-limiter', () => ({ resetRateLimit: jest.fn() }));

const app = express();
app.use(express.json());
app.use('/auth', require('../../src/routes/auth'));
app.use(require('../../src/middleware/error-handler'));
const login = () => request(app).post('/auth/login').send({ email: mockUser.email, password: 'Correct-password-1' });

beforeAll(async () => { mockUser.passwordHash = await bcrypt.hash('Correct-password-1', 4); });
beforeEach(() => { delete mockUser.mfaOptOut; delete mockUser.mfa; Object.assign(mockSettings, { mfaRequiredFor: 'off', mfaOnByDefault: true }); mockOptOut.mockClear(); });

describe('two-step sign-in on by default', () => {
  it('asks someone who has not chosen to set it up, and lets them decline', async () => {
    const asked = await login();
    expect(asked.body).toEqual({ mfaSetupRequired: true, canSkip: true, mfaToken: 'setup-token' });
    expect(asked.body.accessToken).toBeUndefined();

    const skipped = await request(app).post('/auth/mfa/skip').send({ mfaToken: asked.body.mfaToken });
    expect(skipped.status).toBe(200);
    expect(skipped.body.accessToken).toBeTruthy();
    expect((await login()).body.accessToken).toBeTruthy();
  });

  it('does not ask when the server has the default off', async () => {
    mockSettings.mfaOnByDefault = false;
    expect((await login()).body.accessToken).toBeTruthy();
  });

  it('cannot be declined when the server does not allow turning it off', async () => {
    mockSettings.mfaRequiredFor = 'everyone';
    mockUser.mfaOptOut = true;
    const asked = await login();
    expect(asked.body).toMatchObject({ mfaSetupRequired: true, canSkip: false });
    const refused = await request(app).post('/auth/mfa/skip').send({ mfaToken: 'setup-token' });
    expect(refused.body.code).toBe('MFA_REQUIRED_BY_POLICY');
    expect(mockOptOut).not.toHaveBeenCalled();
  });

  it('never lets the code step of someone who has it on be skipped', async () => {
    mockUser.mfa = { enabled: true };
    const asked = await login();
    expect(asked.body).toEqual({ mfaRequired: true, mfaToken: 'verify-token' });
    const refused = await request(app).post('/auth/mfa/skip').send({ mfaToken: 'verify-token' });
    expect(refused.status).toBe(401);
    expect(refused.body.accessToken).toBeUndefined();
  });
});
