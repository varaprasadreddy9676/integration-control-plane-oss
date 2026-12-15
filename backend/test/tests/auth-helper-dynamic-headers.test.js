const crypto = require('crypto');

jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const { buildAuthHeaders } = require('../../src/processor/auth-helper');

describe('CUSTOM_HEADERS dynamic headers', () => {
  const fixedNow = 1_700_000_000_000;
  beforeEach(() => { jest.spyOn(Date, 'now').mockReturnValue(fixedNow); });
  afterEach(() => { jest.restoreAllMocks(); });

  test('creates a fresh nonce and digest from key, nonce and salt', async () => {
    jest.spyOn(crypto, 'randomBytes').mockReturnValue(Buffer.from([0xab, 0xcd]));
    const headers = await buildAuthHeaders({ outgoingAuthType: 'CUSTOM_HEADERS', outgoingAuthConfig: {
      headers: { 'content-type': 'application/json' },
      dynamicHeaders: { key: 'tenant-key', salt: 'private-salt', randomByteCount: 2 },
    } });
    const nonce = '1700000000|abcd';
    expect(headers.nonce).toBe(nonce);
    expect(headers.key).toBe('tenant-key');
    expect(headers.signature).toBe(crypto.createHash('sha512').update(`tenant-key|${nonce}|private-salt`).digest('hex'));
  });

  test.each([{ salt: 's' }, { key: 'k' }])('rejects missing key or salt', async (dynamicHeaders) => {
    await expect(buildAuthHeaders({ outgoingAuthType: 'CUSTOM_HEADERS', outgoingAuthConfig: {
      headers: {}, dynamicHeaders,
    } })).rejects.toThrow('CUSTOM_HEADERS dynamicHeaders requires key and salt');
  });
});
