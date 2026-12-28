'use strict';

const mockRequest = jest.fn(async () => ({ status: 200, headers: {}, body: '', bodyTruncated: false }));
jest.mock('../../src/stages/http/client', () => ({ request: mockRequest }));
jest.mock('../../src/services/sending-guard', () => ({ assertSendingAllowed: jest.fn() }), { virtual: true });
jest.mock('../../src/examples/demo-target', () => ({ handleDemoRequest: jest.fn(async () => null) }));
jest.mock('../../src/services/self-check-target', () => ({ handleSelfCheckRequest: jest.fn(async () => null) }));

const { requestAxiosForOrg } = require('../../src/services/destination-http-client');

const limitFor = async (responseType) => {
  mockRequest.mockClear();
  await requestAxiosForOrg({ url: 'https://files.example.com/a', responseType }, 0);
  return mockRequest.mock.calls[0][0].maxResponseBytes;
};

describe('how large a download may be', () => {
  it('allows files of up to 25 MB, however they are asked for', async () => {
    expect(await limitFor('arraybuffer')).toBe(25 * 1024 * 1024);
    expect(await limitFor('stream')).toBe(25 * 1024 * 1024);
  });

  it('keeps the default for ordinary replies', async () => {
    expect(await limitFor(undefined)).toBeUndefined();
  });
});
