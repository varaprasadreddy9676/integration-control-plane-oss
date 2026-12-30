'use strict';

const mockFetch = jest.fn();
jest.mock('../../src/services/destination-http-client', () => ({
  requestFetchForOrg: (url, options) => mockFetch(url, options),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(), toObjectId: (id) => id }));

const { buildAuthHeaders } = require('../../src/processor/auth-helper');
const { validTokenExchange } = require('../../src/stages/credentials');

const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const session = (overrides = {}) => ({
  orgId: 1,
  outgoingAuthType: 'CUSTOM',
  outgoingAuthConfig: {
    headers: { client_id: 'client-1' },
    tokenMode: 'session',
    tokenEndpoint: 'https://provider.example.test/authenticate',
    tokenRequestMethod: 'get',
    tokenRequestHeaders: { client_secret: 'very-secret' },
    tokenRequestQuery: { username: 'u1', password: 'p w' },
    tokenResponsePath: 'status_cd',
    tokenSuccessValue: '1',
    ...overrides,
  },
});

beforeEach(() => mockFetch.mockReset());

describe('custom session sign-in', () => {
  it('signs in with the configured fields and sends only the fixed headers, with no token', async () => {
    mockFetch.mockResolvedValue(reply({ status_cd: '1' }));

    const headers = await buildAuthHeaders(session(), 'POST', 'https://provider.example.test/send');

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe('https://provider.example.test/authenticate?username=u1&password=p+w');
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', headers: { client_secret: 'very-secret' } });
    expect(headers).toEqual({ client_id: 'client-1' });
  });

  it('fails when the provider does not confirm, without repeating the address or answer', async () => {
    mockFetch.mockResolvedValue(reply({ status_cd: '0', note: 'very-secret' }));

    await expect(buildAuthHeaders(session(), 'POST', 'https://provider.example.test/send'))
      .rejects.toThrow(/^Custom token fetch failed: Custom session or token authentication failed$/);
  });

  it('refuses to send configured sign-in fields over plain HTTP', async () => {
    await expect(buildAuthHeaders(session({ tokenEndpoint: 'http://provider.example.test/authenticate' }), 'POST', 'x'))
      .rejects.toThrow('require HTTPS');
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('a stage exchanging a saved login for a token', () => {
  const exchange = { url: 'https://api.example.test/login', responseField: 'token', bodyFields: ['userId', 'password'] };

  it('only accepts the stage’s single approved HTTPS origin', () => {
    expect(validTokenExchange(exchange, ['https://api.example.test'])).toBe(true);
    expect(validTokenExchange(exchange, ['https://other.example.test'])).toBe(false);
    expect(validTokenExchange(exchange, ['https://api.example.test', 'https://other.example.test'])).toBe(false);
    expect(validTokenExchange({ ...exchange, url: 'http://api.example.test/login' }, ['http://api.example.test'])).toBe(false);
  });
});
