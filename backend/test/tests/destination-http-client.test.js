'use strict';

const http = require('http');
const mockOrganizations = {};
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: () => ({ findOne: async ({ orgId }) => mockOrganizations[orgId] || null }) })),
}));

const { requestForOrg, normalizeAllowlist } = require('../../src/services/destination-http-client');

describe('organization-scoped destination HTTP client', () => {
  let server;
  let baseUrl;
  let resolve;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/redirect-private') {
        res.writeHead(302, { Location: 'http://10.0.0.1/secret' });
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('ok');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://internal.example.test:${server.address().port}`;
    resolve = async (hostname) => hostname === 'internal.example.test' ? ['127.0.0.1'] : ['10.2.3.4'];
  });

  afterAll(() => new Promise((done) => server.close(done)));

  it('allows an explicitly allowlisted organization host and pins the resolved address', async () => {
    mockOrganizations[84] = { internalNetworkAllowlist: ['internal.example.test'] };
    const response = await requestForOrg({ url: `${baseUrl}/ok`, resolve }, 84);
    expect(response.status).toBe(200);
    expect(response.body).toBe('ok');
  });

  it('allows localhost only when the organization lists localhost', async () => {
    mockOrganizations[84] = { internalNetworkAllowlist: ['localhost'] };
    const response = await requestForOrg({
      url: `http://localhost:${server.address().port}/ok`,
      resolve: async () => ['127.0.0.1'],
    }, 84);
    expect(response.status).toBe(200);
  });

  it.each([
    'http://169.254.169.254/latest/meta-data',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://100.64.0.1/',
  ])('blocks private destination %s by default', async (url) => {
    await expect(requestForOrg({ url, resolve }, 84)).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
  });

  it.each(['mongodb', 'clickhouse'])('blocks Docker service name %s when it resolves to private addresses', async (host) => {
    await expect(requestForOrg({ url: `http://${host}:8123/`, resolve }, 84)).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
  });

  it('blocks a hostname resolving to private space unless the organization allowlists it', async () => {
    await expect(requestForOrg({ url: 'http://rebind.example.test/', resolve }, 84)).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
  });

  it('never allows cloud metadata even when the organization lists that address', async () => {
    mockOrganizations[84] = { internalNetworkAllowlist: ['169.254.169.254'] };
    await expect(requestForOrg({ url: 'http://169.254.169.254/', resolve }, 84)).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
  });

  it('normalizes and validates the SUPER_ADMIN-managed allowlist values', () => {
    expect(normalizeAllowlist(['LOCALHOST', '10.0.0.4', 'localhost'])).toEqual(['localhost', '10.0.0.4']);
    expect(() => normalizeAllowlist(['*.internal.example'])).toThrow(/hostnames or IP addresses/);
  });

  it('revalidates redirects and blocks a redirect to a private address', async () => {
    mockOrganizations[84] = { internalNetworkAllowlist: ['internal.example.test'] };
    await expect(requestForOrg({ url: `${baseUrl}/redirect-private`, resolve }, 84)).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
  });
});
