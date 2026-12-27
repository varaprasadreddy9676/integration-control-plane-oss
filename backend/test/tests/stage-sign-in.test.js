'use strict';

// A step can sign in for a short-lived token before its call. Nothing here is about one partner:
// the address, the body, where the token is and how long it lasts are all the step's settings.
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { signInToken, clearSignInTokens } = require('../../src/stages/sign-in');
const { resolveTemplate } = require('../../src/stages/binding');
const { validateStages } = require('../../src/stages/config');

const signIn = {
  url: 'https://partner.example.com/auth/login',
  body: { email: '{{ credential.username }}', password: '{{ credential.password }}' },
  tokenPath: 'data.access',
  validForSeconds: 600,
};
const values = { username: 'ops@example.com', password: 'p4ss-word' };
const ok = (token) => ({ status: 200, body: JSON.stringify({ data: { access: token } }) });
const args = (send, extra = {}) => ({ orgId: 1, signIn, values, allowedOrigins: ['https://partner.example.com'], send, ...extra });

beforeEach(() => clearSignInTokens());

describe('signing in for a token', () => {
  it('sends the saved values and reads the token from where the step says', async () => {
    const send = jest.fn(async () => ok('tok-1'));
    await expect(signInToken(args(send))).resolves.toBe('tok-1');
    expect(send.mock.calls[0][0]).toMatchObject({ method: 'POST', url: signIn.url, maxRedirects: 0 });
    expect(JSON.parse(send.mock.calls[0][0].body)).toEqual({ email: 'ops@example.com', password: 'p4ss-word' });
  });

  it('reuses the token until shortly before it expires, and signs in once for calls made together', async () => {
    const send = jest.fn(async () => ok('tok-1'));
    let now = 1000000;
    const at = () => now;
    await Promise.all([signInToken(args(send, { now: at })), signInToken(args(send, { now: at }))]);
    now += 500 * 1000;
    await signInToken(args(send, { now: at }));
    expect(send).toHaveBeenCalledTimes(1);
    now += 60 * 1000;
    await signInToken(args(send, { now: at }));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('signs in again when the saved password changes', async () => {
    const send = jest.fn(async () => ok('tok'));
    await signInToken(args(send));
    await signInToken(args(send, { values: { ...values, password: 'new' } }));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('never sends the password to an address that was not allowed', async () => {
    const send = jest.fn();
    await expect(signInToken(args(send, { allowedOrigins: ['https://other.example.com'] }))).rejects.toThrow(/not.*allowed/i);
    expect(send).not.toHaveBeenCalled();
  });

  it('fails without repeating the reply or the password, and tries again next time', async () => {
    const send = jest.fn(async () => ({ status: 401, body: 'bad password p4ss-word' }));
    const error = await signInToken(args(send)).catch((e) => e);
    expect(error.code).toBe('SIGN_IN_FAILED');
    expect(error.message).not.toContain('p4ss-word');
    await signInToken(args(send)).catch(() => {});
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('a value under a key that changes', () => {
  it('is reached with *, meaning the first entry', () => {
    const delivery = { response: { body: { result: [{ 919999999999: { message_id: 'wamid.1' } }] } } };
    expect(resolveTemplate('{{ delivery.response.body.result.0.*.message_id }}', { delivery })).toBe('wamid.1');
  });
});

describe('saving a step that signs in', () => {
  const stage = (auth) => ({
    id: 's1', name: 'Check status', hook: 'after_delivery', schedule: { everySeconds: 600, maxAgeSeconds: 86400 },
    runner: { type: 'http', config: { method: 'GET', url: 'https://partner.example.com/report' } },
    auth,
  });
  const auth = { credentialRef: 'cred_1', headers: { Authorization: 'Bearer {{ credential.token }}' }, allowedOrigins: ['https://partner.example.com'], signIn };
  const problems = (value) => validateStages([stage(value)], { runners: require('../../src/stages/runners') });
  const text = (result) => JSON.stringify(result.errors || result.problems || result);

  it('is accepted', () => expect(text(problems(auth))).not.toMatch(/signIn/));
  it('needs the sign-in address among the allowed ones', () => {
    expect(text(problems({ ...auth, allowedOrigins: ['https://other.example.com'] }))).toMatch(/signIn\.url/);
  });
  it('needs a token path', () => expect(text(problems({ ...auth, signIn: { ...signIn, tokenPath: '' } }))).toMatch(/signIn\.tokenPath/));
});

describe('a step that signs in, run from start to finish', () => {
  it('calls with the fresh token, reads the reply and finishes on a final status', async () => {
    const runners = require('../../src/stages/runners');
    const { executeStage } = require('../../src/stages/executor');
    const calls = [];
    const request = jest.fn(async (options) => {
      calls.push(options);
      if (options.url === signIn.url) return ok('tok-9');
      return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ report: { state: 'read' } }) };
    });
    const result = await executeStage({
      stage: {
        id: 's1', name: 'Check status', hook: 'after_delivery', timeoutMs: 5000,
        runner: {
          type: 'http',
          config: {
            method: 'GET', url: 'https://partner.example.com/report', query: { message_id: '{{ delivery.response.body.result.0.*.message_id }}' },
            extract: [{ name: 'state', from: 'response.body.report.state' }],
            status: { from: 'state', map: { read: 'READ', failed: 'FAILED' }, otherwise: 'PENDING' }, doneWhen: ['READ', 'FAILED'],
          },
        },
        auth: { credentialRef: 'cred_1', headers: { Authorization: 'Bearer {{ credential.token }}' }, allowedOrigins: ['https://partner.example.com'], signIn },
      },
      scope: { delivery: { response: { body: { result: [{ 919999999999: { message_id: 'wamid.7' } }] } } } },
      meta: { orgId: 1 },
      deps: { runners, resolveCredential: async () => values, lookup: async () => null, request, policy: {} },
    });
    expect(result.outcome).toBe('ok');
    expect(result).toMatchObject({ status: 'READ', done: true });
    const report = calls.find((call) => call.url !== signIn.url);
    expect(report.url).toContain('message_id=wamid.7');
    expect(report.credential.headers).toEqual({ Authorization: 'Bearer tok-9' });
    expect(JSON.stringify(result)).not.toMatch(/p4ss-word|tok-9/);
  });
});
