'use strict';

/**
 * What a delivery or a script could do before must still work: large replies and files, its own time
 * limit, form posts, and the ordinary headers servers expect.
 */

const mockRequest = jest.fn();
jest.mock('../../src/stages/http/client', () => ({ request: mockRequest }));
jest.mock('../../src/services/sending-guard', () => ({ assertSendingAllowed: jest.fn() }));
jest.mock('../../src/examples/demo-target', () => ({ handleDemoRequest: jest.fn(async () => null) }));
jest.mock('../../src/services/self-check-target', () => ({ handleSelfCheckRequest: jest.fn(async () => null) }));

const { requestAxiosForOrg, requestFetchForOrg } = require('../../src/services/destination-http-client');

const url = 'https://partner.example.com/a';
const sent = () => mockRequest.mock.calls[0][0];

beforeEach(() => {
  mockRequest.mockReset();
  mockRequest.mockResolvedValue({ status: 200, headers: {}, body: '', bodyTruncated: false });
});

describe('outbound calls', () => {
  it.each([undefined, 'arraybuffer', 'stream'])('accept replies of up to 25 MB (%s)', async (responseType) => {
    await requestAxiosForOrg({ url, responseType }, 0);
    expect(sent().maxResponseBytes).toBe(responseType === 'stream' ? 100 * 1024 * 1024 : 25 * 1024 * 1024);
  });

  it('leave the time limit to the caller that has its own timer', async () => {
    const { signal } = new AbortController();
    await requestFetchForOrg(url, { signal }, 0);
    expect(sent().timeoutMs).toBeGreaterThanOrEqual(1200000);
    expect(sent().signal).toBe(signal);
  });

  it('keep a time limit given as a number', async () => {
    await requestAxiosForOrg({ url, timeout: 45000 }, 0);
    expect(sent().timeoutMs).toBe(45000);
  });

  it('report a call stopped by the caller as an AbortError', async () => {
    const controller = new AbortController();
    controller.abort();
    mockRequest.mockRejectedValue(Object.assign(new Error('The call was cancelled'), { code: 'ABORTED' }));
    await expect(requestFetchForOrg(url, { signal: controller.signal }, 0)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('send form posts as form posts', async () => {
    await requestAxiosForOrg({ url, method: 'POST', data: new URLSearchParams({ a: '1', b: '2' }) }, 0);
    expect(sent().body).toBe('a=1&b=2');
    expect(sent().headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  });

  it('send the ordinary headers, without replacing the caller\'s', async () => {
    await requestFetchForOrg(url, { headers: { 'User-Agent': 'theirs' } }, 0);
    expect(sent().headers).toEqual({ accept: '*/*', 'User-Agent': 'theirs' });
  });

  it('send lists and nested query parameters as before', async () => {
    await requestAxiosForOrg({ url, params: { id: [1, 2], f: { a: 1 }, skip: null } }, 0);
    expect(decodeURIComponent(new URL(sent().url).search)).toBe('?id[]=1&id[]=2&f[a]=1');
  });

  it('read JSON that is labelled as text', async () => {
    mockRequest.mockResolvedValue({ status: 200, headers: { 'content-type': 'text/plain' }, body: '{"token":"abc"}', bodyTruncated: false });
    expect((await requestAxiosForOrg({ url }, 0)).data).toEqual({ token: 'abc' });
  });

  it('fail a script call on an error status, and only when asked to', async () => {
    mockRequest.mockResolvedValue({ status: 500, headers: {}, body: 'down', bodyTruncated: false });
    await expect(requestAxiosForOrg({ url, throwOnErrorStatus: true }, 0)).rejects.toThrow('status code 500');
    await expect(requestAxiosForOrg({ url }, 0)).resolves.toMatchObject({ status: 500 });
  });

  it('give a call with no time limit minutes, not seconds', async () => {
    await requestFetchForOrg(url, {}, 0);
    expect(sent().timeoutMs).toBe(5 * 60 * 1000);
  });

  it('let a streamed download be larger than an ordinary reply', async () => {
    await requestAxiosForOrg({ url, responseType: 'stream' }, 0);
    expect(sent().maxResponseBytes).toBe(100 * 1024 * 1024);
  });

  it('show every reply header', async () => {
    mockRequest.mockResolvedValue({ status: 200, headers: { 'x-request-id': '7' }, body: '', bodyTruncated: false });
    const seen = {};
    (await requestFetchForOrg(url, {}, 0)).headers.forEach((value, name) => { seen[name] = value; });
    expect(seen).toEqual({ 'x-request-id': '7' });
  });
});
