'use strict';

const express = require('express');
const request = require('supertest');
const crypto = require('crypto');

const mockConfig = {
  frontendUrl: 'https://console.example.test',
  security: { jwtSecret: 'test-secret-12345', jwtExpiresIn: '12h' },
  oidc: {
    issuerUrl: 'https://identity.example.test',
    clientId: 'test-client',
    clientSecret: 'test-secret',
    buttonLabel: 'Company login',
    scopes: 'openid email profile',
    allowedDomains: [],
    redirectUri: '',
  },
};
const mockOidcState = {
  discovery: jest.fn(async () => ({ mocked: true })),
  buildAuthorizationUrl: jest.fn((_config, params) => {
    const url = new URL('https://identity.example.test/authorize');
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    return url;
  }),
  authorizationCodeGrant: jest.fn(),
};
const mockDbState = { collections: new Map() };
let latestStateCookie = '';
let latestState = '';

jest.mock('../../src/config', () => mockConfig);
jest.mock('../../src/services/oidc-client', () => ({ getOidcClient: jest.fn(async () => mockOidcState) }));
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({
    collection(name) {
      if (!mockDbState.collections.has(name)) {
        const rows = [];
        mockDbState.collections.set(name, {
          rows,
          createIndex: jest.fn(async () => 'ttl'),
          insertOne: jest.fn(async (doc) => { rows.push(doc); return { insertedId: `${name}-${rows.length}` }; }),
          find: jest.fn(() => ({ toArray: async () => rows })),
          findOne: jest.fn(async ({ _id }) => rows.find((doc) => doc._id === _id) || null),
          replaceOne: jest.fn(async ({ _id }, doc) => { const index = rows.findIndex((row) => row._id === _id); if (index < 0) rows.push(doc); else rows[index] = doc; return { acknowledged: true }; }),
          deleteOne: jest.fn(async ({ _id }) => { const index = rows.findIndex((row) => row._id === _id); if (index < 0) return { deletedCount: 0 }; rows.splice(index, 1); return { deletedCount: 1 }; }),
          findOneAndDelete: jest.fn(async (query) => {
            const index = rows.findIndex((doc) => Object.entries(query).every(([key, value]) => {
              if (value && value.$gt) return doc[key] > value.$gt;
              return doc[key] === value;
            }));
            return index < 0 ? null : rows.splice(index, 1)[0];
          }),
        });
      }
      return mockDbState.collections.get(name);
    },
  })),
  toObjectId: (id) => id,
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/middleware/auth', () => (_req, _res, next) => next());
jest.mock('../../src/middleware/audit', () => ({
  auditAuth: {
    login: jest.fn(() => jest.fn()),
    ssoLogin: jest.fn((success, _user, _code) => async (req) => {
      mockAuditEvents.push({ success, method: 'sso', req });
    }),
  },
  auditAdmin: {},
}));

const mockAuditEvents = [];
const data = require('../../src/data');
const ssoProviders = require('../../src/services/sso-providers');
const { encrypt } = require('../../src/utils/secret-crypto');
const jwt = require('jsonwebtoken');

function appWithAuth() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', require('../../src/routes/auth'));
  app.use(require('../../src/middleware/error-handler'));
  return app;
}

const activeUser = () => ({
  _id: { toString: () => 'user-1' },
  email: 'member@example.com',
  role: 'ORG_USER',
  orgId: 21,
  isActive: true,
});

async function beginLogin(app, redirect = '/dashboard', providerId = 'environment') {
  const res = await request(app).get('/api/v1/auth/sso/start').query({ redirect, provider: providerId });
  latestStateCookie = res.headers['set-cookie']?.[0]?.split(';')[0] || '';
  latestState = new URL(res.headers.location).searchParams.get('state') || '';
  return res;
}

async function callback(app, code = 'valid-code', state = latestState) {
  const call = request(app).get('/api/v1/auth/sso/callback').query({ code, state });
  if (latestStateCookie) call.set('Cookie', latestStateCookie);
  return call;
}

describe('optional OIDC SSO routes', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    mockAuditEvents.length = 0;
    mockDbState.collections = new Map();
    latestStateCookie = '';
    latestState = '';
    Object.assign(mockConfig, {
      frontendUrl: 'https://console.example.test',
      oidc: {
        issuerUrl: 'https://identity.example.test', clientId: 'test-client', clientSecret: 'test-secret',
        buttonLabel: 'Company login', scopes: 'openid email profile', allowedDomains: [], redirectUri: '',
      },
    });
    mockOidcState.authorizationCodeGrant.mockImplementation(async (_config, callbackUrl, checks) => {
      const code = callbackUrl.searchParams.get('code');
      if (!checks.expectedNonce) throw new Error('nonce missing');
      if (['wrong_nonce', 'wrong_audience', 'wrong_issuer', 'expired', 'bad_signature'].includes(code)) {
        throw new Error(`invalid ${code}`);
      }
      return { claims: () => ({ email: 'member@example.com', email_verified: true }) };
    });
    data.getUserByEmail = jest.fn(async () => activeUser());
    data.getUserById = jest.fn(async () => activeUser());
    data.setUserLastLogin = jest.fn(async () => undefined);
    data.createUser = jest.fn();
    app = appWithAuth();
  });

  it('reports disabled configuration and returns 404 from start', async () => {
    mockConfig.oidc.clientSecret = '';
    expect((await request(app).get('/api/v1/auth/sso/config')).body).toEqual({ providers: [] });
    expect((await request(app).get('/api/v1/auth/sso/start')).status).toBe(404);
  });

  it('exposes only enabled and label in the public SSO configuration', async () => {
    const res = await request(app).get('/api/v1/auth/sso/config');
    expect(res.body).toEqual({ providers: [{ id: 'environment', type: 'oidc', label: 'Company login' }] });
    expect(Object.keys(res.body.providers[0]).sort()).toEqual(['id', 'label', 'type']);
  });

  async function addProvider(value) {
    const db = await require('../../src/mongodb').getDbSafe();
    return ssoProviders.save(db, { enabled: true, allowedDomains: [], order: 0, ...value }, null, { id: 'admin', role: 'SUPER_ADMIN' });
  }

  it.each([
    ['google', { label: 'Continue with Google' }],
    ['microsoft', { label: 'Continue with Microsoft', directoryId: '11111111-1111-4111-8111-111111111111' }],
    ['oidc', { label: 'Work login', issuerUrl: 'https://identity.example.test' }],
  ])('starts and completes %s OIDC provider with provider-bound state', async (type, extra) => {
    const provider = await addProvider({ type, clientId: 'provider-client', clientSecret: 'provider-secret', ...extra });
    await beginLogin(app, '/dashboard', provider.id);
    expect(mockDbState.collections.get('oidc_login_states').rows[0].providerId).toBe(provider.id);
    expect((await callback(app)).headers.location).toContain('/login/sso?code=');
  });

  it('refuses a provider disabled after authorization starts', async () => {
    const provider = await addProvider({ type: 'google', clientId: 'provider-client', clientSecret: 'provider-secret', label: 'Continue with Google' });
    await beginLogin(app, '/dashboard', provider.id);
    const db = await require('../../src/mongodb').getDbSafe();
    const row = mockDbState.collections.get('sso_providers').rows.find((entry) => entry._id === provider.id);
    row.enabled = false;
    const res = await callback(app);
    expect(res.headers.location).toContain('sso_error=provider_unavailable');
  });

  it('uses only a verified primary GitHub email', async () => {
    const provider = await addProvider({ type: 'github', clientId: 'github-client', clientSecret: 'github-secret', label: 'Continue with GitHub' });
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('access_token')) return { ok: true, json: async () => ({ access_token: 'gh-token' }) };
      if (String(url).endsWith('/user')) return { ok: true, json: async () => ({ id: 71 }) };
      return { ok: true, json: async () => [{ email: 'member@example.com', primary: true, verified: false }] };
    });
    try {
      await beginLogin(app, '/dashboard', provider.id);
      const res = await callback(app);
      expect(res.headers.location).toContain('sso_error=email_unverified');
      expect(global.fetch).toHaveBeenCalledTimes(3);
    } finally { global.fetch = originalFetch; }
  });

  it('accepts the verified primary GitHub email', async () => {
    const provider = await addProvider({ type: 'github', clientId: 'github-client', clientSecret: 'github-secret', label: 'Continue with GitHub' });
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('access_token')) return { ok: true, json: async () => ({ access_token: 'gh-token' }) };
      if (String(url).endsWith('/user')) return { ok: true, json: async () => ({ id: 71 }) };
      return { ok: true, json: async () => [{ email: 'member@example.com', primary: true, verified: true }] };
    });
    try {
      await beginLogin(app, '/dashboard', provider.id);
      expect((await callback(app)).headers.location).toContain('/login/sso?code=');
    } finally { global.fetch = originalFetch; }
  });

  it('auto-joins a matching domain with the configured role and audits provider and rule', async () => {
    const provider = await addProvider({ type: 'google', clientId: 'provider-client', clientSecret: 'provider-secret', label: 'Continue with Google', autoJoinRules: [{ id: 'rule-a', domain: 'example.com', orgId: 42, role: 'ORG_ADMIN' }] });
    const created = { ...activeUser(), role: 'ORG_ADMIN', orgId: 42 };
    data.getUserByEmail.mockResolvedValueOnce(null);
    data.createUser.mockResolvedValueOnce(created);
    const db = await require('../../src/mongodb').getDbSafe();
    await beginLogin(app, '/dashboard', provider.id);
    expect((await callback(app)).headers.location).toContain('/login/sso?code=');
    expect(data.createUser).toHaveBeenCalledWith(expect.objectContaining({ email: 'member@example.com', passwordHash: null, role: 'ORG_ADMIN', orgId: 42, createdBy: 'sso' }));
    expect(mockDbState.collections.get('audit_logs').rows.at(-1)).toMatchObject({ action: 'user_created', metadata: { method: 'sso', providerId: provider.id, ruleId: 'rule-a' } });
  });

  it('refuses an unknown email when no auto-join rule matches', async () => {
    const provider = await addProvider({ type: 'google', clientId: 'provider-client', clientSecret: 'provider-secret', label: 'Continue with Google', autoJoinRules: [{ id: 'rule-a', domain: 'other.example', orgId: 42, role: 'ORG_USER' }] });
    data.getUserByEmail.mockResolvedValue(null);
    await beginLogin(app, '/dashboard', provider.id);
    expect((await callback(app)).headers.location).toContain('sso_error=user_not_found');
    expect(data.createUser).not.toHaveBeenCalled();
  });

  it.each(['https://evil.test/path', '//evil.test/path'])('rejects a non-local redirect %s', async (redirect) => {
    const res = await beginLogin(app, redirect);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/login?sso_error=redirect_invalid');
    expect(mockAuditEvents.at(-1)).toMatchObject({ success: false, method: 'sso' });
  });

  it('stores state, nonce and PKCE data with the requested local redirect', async () => {
    const res = await beginLogin(app, '/logs?orgId=21');
    expect(res.status).toBe(302);
    expect(new URL(res.headers.location).searchParams.get('code_challenge')).toHaveLength(43);
    expect(res.headers['set-cookie'][0]).toContain('HttpOnly');
    expect(res.headers['set-cookie'][0]).toContain('SameSite=Lax');
    const stored = mockDbState.collections.get('oidc_login_states').rows[0];
    expect(stored.state).toBe(latestState);
    expect(stored.nonce).toHaveLength(43);
    expect(stored.codeVerifier).toHaveLength(43);
    expect(stored.redirect).toBe('/logs?orgId=21');
    expect(new URL(res.headers.location).searchParams.get('code_challenge'))
      .toBe(crypto.createHash('sha256').update(stored.codeVerifier).digest('base64url'));
    expect(stored.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it.each([
    ['missing', undefined],
    ['mismatched', 'wrong-state'],
  ])('rejects %s callback state', async (_name, state) => {
    const res = await request(app).get('/api/v1/auth/sso/callback').query(state ? { state, code: 'valid-code' } : {});
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('sso_error=state_invalid');
  });

  it('consumes valid callback state once', async () => {
    await beginLogin(app);
    expect((await callback(app)).headers.location).toContain('/login/sso?code=');
    const reused = await callback(app);
    expect(reused.headers.location).toContain('sso_error=state_invalid');
  });

  it('rejects callback state when the initiating browser cookie is missing', async () => {
    await beginLogin(app);
    const res = await request(app).get('/api/v1/auth/sso/callback').query({ code: 'valid-code', state: latestState });
    expect(res.headers.location).toContain('sso_error=state_invalid');
    expect(mockOidcState.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('rejects state started for another provider or browser', async () => {
    const first = await addProvider({ type: 'google', clientId: 'one', clientSecret: 'secret-one', label: 'Continue with Google' });
    const second = await addProvider({ type: 'oidc', clientId: 'two', clientSecret: 'secret-two', label: 'Work', issuerUrl: 'https://identity.example.test' });
    await beginLogin(app, '/dashboard', first.id);
    const stateFromFirst = latestState;
    const firstCookie = latestStateCookie;
    await beginLogin(app, '/dashboard', second.id);
    const secondCookie = latestStateCookie;
    const wrongProvider = await request(app).get('/api/v1/auth/sso/callback').query({ code: 'valid-code', state: stateFromFirst }).set('Cookie', secondCookie);
    expect(wrongProvider.headers.location).toContain('sso_error=state_invalid');
    const wrongBrowser = await request(app).get('/api/v1/auth/sso/callback').query({ code: 'valid-code', state: latestState }).set('Cookie', firstCookie);
    expect(wrongBrowser.headers.location).toContain('sso_error=state_invalid');
    expect(mockOidcState.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it.each(['wrong_nonce', 'wrong_audience', 'wrong_issuer', 'expired', 'bad_signature'])('rejects provider token failure: %s', async (code) => {
    await beginLogin(app);
    const res = await callback(app, code);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('sso_error=login_failed');
    expect(mockAuditEvents.at(-1)).toMatchObject({ success: false, method: 'sso' });
  });

  it('rejects an unverified email claim', async () => {
    mockOidcState.authorizationCodeGrant.mockResolvedValue({ claims: () => ({ email: 'member@example.com', email_verified: false }) });
    await beginLogin(app);
    const res = await callback(app);
    expect(res.headers.location).toContain('sso_error=email_unverified');
  });

  it('accepts a missing email_verified claim only for a tenant-specific Entra issuer', async () => {
    mockConfig.oidc.issuerUrl = 'https://login.microsoftonline.com/12345678-1234-4234-8234-123456789abc/v2.0';
    mockOidcState.authorizationCodeGrant.mockResolvedValue({ claims: () => ({ email: 'member@example.com' }) });
    await beginLogin(app);
    expect((await callback(app)).headers.location).toContain('/login/sso?code=');
  });

  it('refuses unknown email without creating a user', async () => {
    data.getUserByEmail.mockResolvedValue(null);
    await beginLogin(app);
    const res = await callback(app);
    expect(res.headers.location).toContain('sso_error=user_not_found');
    expect(data.createUser).not.toHaveBeenCalled();
  });

  it('refuses inactive users', async () => {
    data.getUserByEmail.mockResolvedValue({ ...activeUser(), isActive: false });
    await beginLogin(app);
    expect((await callback(app)).headers.location).toContain('sso_error=user_inactive');
  });

  it('enforces the configured email domain allowlist', async () => {
    mockConfig.oidc.allowedDomains = ['another.example'];
    await beginLogin(app);
    expect((await callback(app)).headers.location).toContain('sso_error=domain_not_allowed');
    expect(data.getUserByEmail).not.toHaveBeenCalled();
  });

  it('exchanges a one-time code for the login response shape and rejects reuse', async () => {
    await beginLogin(app, '/settings');
    const callbackRes = await callback(app);
    const code = new URL(callbackRes.headers.location).searchParams.get('code');
    const exchange = await request(app).post('/api/v1/auth/sso/exchange').send({ code });
    expect(exchange.status).toBe(200);
    expect(Object.keys(exchange.body).sort()).toEqual(['accessToken', 'user']);
    expect(exchange.body.user).toEqual({ id: 'user-1', email: 'member@example.com', role: 'ORG_USER', orgId: 21, isActive: true });
    expect(jwt.verify(exchange.body.accessToken, 'test-secret-12345')).toMatchObject({ email: 'member@example.com', role: 'ORG_USER', orgId: 21 });
    expect((await request(app).post('/api/v1/auth/sso/exchange').send({ code })).status).toBe(401);
    expect(mockAuditEvents.filter((event) => event.success && event.method === 'sso')).toHaveLength(1);
    expect(mockAuditEvents.some((event) => !event.success && event.method === 'sso')).toBe(true);
    const storedCodes = mockDbState.collections.get('oidc_exchange_codes').rows;
    expect(storedCodes).toHaveLength(0);
  });
});
