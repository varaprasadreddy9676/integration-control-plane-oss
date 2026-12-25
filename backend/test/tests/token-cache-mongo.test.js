'use strict';

// Outbound OAUTH2 and CUSTOM tokens: requested once, kept with the integration they belong to, and
// never used for another partner or after the auth settings changed. Needs STAGE_MONGO_TEST_URI.
const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `token_cache_${process.pid}`;
}

const mockRequest = jest.fn();
jest.mock('../../src/services/destination-http-client', () => ({
  ...jest.requireActual('../../src/services/destination-http-client'),
  requestFetchForOrg: (...args) => mockRequest(...args),
}));

const mongodb = require('../../src/mongodb');
const { mapIntegrationFromMongo } = require('../../src/data/helpers');
const { buildAuthHeaders, clearCachedToken } = require('../../src/processor/auth-helper');
const { tokenExpiry, sendWithTokenRetry, UNKNOWN_EXPIRY_MS } = require('../../src/processor/token-cache');
const { deliverToIntegration } = require('../../src/processor/delivery-engine');
const { maskIntegrationSecrets, SECRET_MASK } = require('../../src/utils/integration-secrets');

jest.setTimeout(30000);
const ORG = 4300;
const TOKEN_URL = 'https://auth.partner.test/token';
const TARGET = 'https://api.partner.test/orders';
const reply = (status, body) => {
  const text = async () => JSON.stringify(body);
  return { ok: status < 300, status, headers: { get: () => null }, text, json: async () => body, clone: () => ({ text }) };
};
const oauth = { tokenUrl: TOKEN_URL, clientId: 'client', clientSecret: 'secret', scope: 'orders' };

describe('tokenExpiry', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
  it.each([
    ['seconds', 120, 'opaque', now + 120_000],
    ['seconds as text', '120', 'opaque', now + 120_000],
    ['a point in time in seconds', now / 1000 + 60, 'opaque', now + 60_000],
    ['a point in time in milliseconds', now + 60_000, 'opaque', now + 60_000],
    ['an ISO date', '2026-01-01T00:01:00Z', 'opaque', now + 60_000],
    ['the exp of a JWT', undefined, jwt(now / 1000 + 90), now + 90_000],
    ['nothing at all', undefined, 'opaque', now + UNKNOWN_EXPIRY_MS],
  ])('reads %s', (_name, expires, token, expected) => {
    expect(tokenExpiry(expires, token, now).getTime()).toBe(expected);
  });
});

describeMongo('token cache (MongoDB)', () => {
  let configs;
  let issued;
  let sent;
  let revoked;
  let expiresIn;

  beforeAll(async () => {
    configs = (await mongodb.connect()).collection('integration_configs');
  });
  afterAll(async () => {
    await mongodb.getDb().dropDatabase();
    await mongodb.close();
  });
  beforeEach(async () => {
    await configs.deleteMany({});
    issued = [];
    sent = [];
    revoked = new Set();
    expiresIn = 3600;
    mockRequest.mockReset().mockImplementation(async (url, options, orgId) => {
      if (url.includes('/token')) {
        const token = `token-${issued.length + 1}`;
        issued.push({ url, token, orgId });
        return reply(200, { access_token: token, ...(expiresIn ? { expires_in: expiresIn } : {}) });
      }
      const token = String(options.headers.Authorization || '').replace('Bearer ', '');
      sent.push({ url, token });
      return revoked.has(token) ? reply(401, { error: 'expired' }) : reply(200, { ok: true });
    });
  });

  const add = async (extra = {}) => (await configs.insertOne({
    orgId: ORG, name: 'Orders', type: 'ORDER', direction: 'OUTBOUND', isActive: true, targetUrl: TARGET, httpMethod: 'POST', retryCount: 0,
    outgoingAuthType: 'OAUTH2', outgoingAuthConfig: oauth, ...extra,
  })).insertedId;
  // What the delivery engine works with: a mapped object that has `id` and no `_id`.
  const load = async (_id) => mapIntegrationFromMongo(await configs.findOne({ _id }));
  const auth = async (_id) => (await buildAuthHeaders(await load(_id))).Authorization;
  const stored = async (_id) => (await configs.findOne({ _id })).outgoingAuthConfig;
  let eventSeq = 0;
  const deliver = async (_id) => {
    eventSeq += 1;
    return deliverToIntegration(await load(_id), { id: `ev-${eventSeq}`, eventId: `ev-${eventSeq}`, event_type: 'ORDER', orgId: ORG, payload: { n: eventSeq } }, false, 0, null, null, true);
  };

  it('requests one token for several deliveries, encrypted at rest and masked for the API', async () => {
    const id = await add();
    await deliver(id);
    await deliver(id);
    await deliver(id);
    expect(issued).toHaveLength(1);
    expect(sent.map((s) => s.token)).toEqual(['token-1', 'token-1', 'token-1']);

    const [raw] = await mongodb.getDb().collection('integration_configs').aggregate([{ $project: { isCipher: { $regexMatch: { input: '$outgoingAuthConfig._cachedToken', regex: '^enc:' } }, key: { $regexMatch: { input: '$outgoingAuthConfig._tokenSettingsKey', regex: '^enc:' } } } }]).toArray();
    expect(raw).toMatchObject({ isCipher: true, key: true });
    expect(maskIntegrationSecrets({ outgoingAuthConfig: await stored(id) }).outgoingAuthConfig).toMatchObject({ _cachedToken: SECRET_MASK, _tokenSettingsKey: SECRET_MASK });
  });

  it('shares one token request between concurrent deliveries', async () => {
    const id = await add();
    const all = await Promise.all(Array.from({ length: 8 }, () => auth(id)));
    expect(new Set(all)).toEqual(new Set(['Bearer token-1']));
    expect(issued).toHaveLength(1);
  });

  it('keeps a destination with its own auth apart from the integration', async () => {
    const partner = { ...oauth, tokenUrl: 'https://auth.other.test/token', clientId: 'other' };
    const id = await add({
      actions: [
        { id: 'a', name: 'Orders', targetUrl: TARGET },
        { id: 'b', name: 'Other partner', targetUrl: 'https://api.other.test/in', outgoingAuthType: 'OAUTH2', outgoingAuthConfig: partner },
      ],
    });
    await deliver(id);
    await deliver(id);
    const owner = Object.fromEntries(issued.map((entry) => [entry.token, new URL(entry.url).hostname]));
    for (const request of sent) {
      expect(owner[request.token]).toBe(new URL(request.url).hostname === 'api.other.test' ? 'auth.other.test' : 'auth.partner.test');
    }
    expect(sent).toHaveLength(4);
    expect(issued.filter((entry) => entry.url === TOKEN_URL)).toHaveLength(1);
    expect(owner[(await stored(id))._cachedToken]).toBe('auth.partner.test');
  });

  it('leaves the integration’s token alone when a destination with its own auth is refused', async () => {
    const id = await add({
      actions: [{ id: 'b', name: 'Other partner', targetUrl: 'https://api.other.test/in', outgoingAuthType: 'OAUTH2', outgoingAuthConfig: { ...oauth, tokenUrl: 'https://auth.other.test/token' } }],
    });
    await auth(id);
    revoked.add('token-2');
    await deliver(id);
    expect(sent.map((s) => s.token)).toEqual(['token-2']);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await stored(id))._cachedToken).toBe('token-1');
  });

  it('does not save a token requested with settings the integration does not have', async () => {
    const id = await add();
    await buildAuthHeaders({ ...(await load(id)), outgoingAuthConfig: { ...oauth, clientId: 'draft' } });
    expect((await stored(id))._cachedToken).toBeUndefined();
  });

  it.each([
    ['endpoint', { tokenUrl: 'https://auth2.partner.test/token' }],
    ['client', { clientId: 'new-client' }],
    ['secret', { clientSecret: 'new-secret' }],
    ['scope', { scope: 'orders admin' }],
  ])('does not use a cached token after the %s was edited', async (_name, change) => {
    const id = await add();
    await auth(id);
    await configs.updateOne({ _id: id }, { $set: { outgoingAuthConfig: { ...(await stored(id)), ...change } } });
    expect(await auth(id)).toBe('Bearer token-2');
    expect(await auth(id)).toBe('Bearer token-2');
  });

  it('caches CUSTOM tokens too, and gives their request the organization (for its allowed internal hosts)', async () => {
    const id = await add({ outgoingAuthType: 'CUSTOM', outgoingAuthConfig: { tokenEndpoint: TOKEN_URL, tokenRequestBody: '{"user":"u"}' } });
    await auth(id);
    expect(await auth(id)).toBe('Bearer token-1');
    expect(issued).toEqual([{ url: TOKEN_URL, token: 'token-1', orgId: ORG }]);
    await configs.updateOne({ _id: id }, { $set: { 'outgoingAuthConfig.tokenRequestBody': '{"user":"other"}' } });
    expect(await auth(id)).toBe('Bearer token-2');
  });

  it('stops using a token before it expires, also a short-lived one', async () => {
    const id = await add();
    expiresIn = 100;
    await auth(id);
    expect(await auth(id)).toBe('Bearer token-1');
    const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    await configs.updateOne({ _id: id }, { $set: { 'outgoingAuthConfig._tokenLastFetched': ago(85), 'outgoingAuthConfig._tokenExpiresAt': ago(-15) } });
    expect(await auth(id)).toBe('Bearer token-2');
  });

  it('sends once more with a new token when the partner refuses the cached one', async () => {
    const id = await add();
    await deliver(id);
    revoked.add('token-1');
    const result = await deliver(id);
    expect(result.status).toBe('SUCCESS');
    expect(sent.map((s) => s.token)).toEqual(['token-1', 'token-1', 'token-2']);
    await deliver(id);
    expect(issued).toHaveLength(2);
  });

  it('does not send again when the refused token was new, and forgets it', async () => {
    const id = await add();
    revoked.add('token-1');
    const result = await deliver(id);
    expect(result.status).not.toBe('SUCCESS');
    expect(sent).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await stored(id))._cachedToken).toBeUndefined();
  });

  it('replaces a refused token in the URL', async () => {
    const id = await add();
    await auth(id);
    const integration = await load(id);
    const headers = await buildAuthHeaders(integration);
    delete headers.Authorization;
    const urls = [];
    await sendWithTokenRetry({ headers, url: `${TARGET}?t=token-1` }, async (url) => { urls.push(url); return { status: urls.length === 1 ? 403 : 200 }; });
    expect(urls).toEqual([`${TARGET}?t=token-1`, `${TARGET}?t=token-2`]);
  });

  it('forgets a token given a document, a mapped object or an id, and nothing without one', async () => {
    const id = await add();
    for (const target of [await configs.findOne({ _id: id }), await load(id), id, String(id)]) {
      await auth(id);
      await clearCachedToken(target);
      expect((await stored(id))._cachedToken).toBeUndefined();
    }
    await auth(id);
    await clearCachedToken({ ...(await load(id)), id: undefined });
    expect((await stored(id))._cachedToken).toBeDefined();
  });
});
