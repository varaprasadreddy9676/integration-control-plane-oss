'use strict';

// While sending is paused, every outbound transport refuses before any network or socket is touched.
const net = require('net');
const tls = require('tls');
const config = require('../../src/config');
const { request } = require('../../src/stages/http/client');
const { httpPost } = require('../../src/utils/http-post');
const { sendMllpMessage } = require('../../src/services/hl7/mllp-client');

describe('outbound transports while sending is paused', () => {
  let fetchSpy;
  let netSpy;
  let tlsSpy;

  beforeEach(() => {
    config.sending.paused = true;
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('ok'));
    netSpy = jest.spyOn(net, 'Socket');
    tlsSpy = jest.spyOn(tls, 'connect');
  });

  afterEach(() => {
    config.sending.paused = false;
    jest.restoreAllMocks();
  });

  it('the shared HTTP client throws SENDING_PAUSED and makes no request', async () => {
    await expect(request({ url: 'https://example.com/hook', method: 'POST', body: '{}' }))
      .rejects.toMatchObject({ code: 'SENDING_PAUSED', statusCode: 503 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('the communication adapters HTTP helper throws SENDING_PAUSED and makes no request', async () => {
    await expect(Promise.resolve().then(() => httpPost({ url: 'https://example.com/sms', body: {} })))
      .rejects.toMatchObject({ code: 'SENDING_PAUSED' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('HL7 MLLP refuses before opening a socket', async () => {
    await expect(sendMllpMessage('MSH|^~\\&|A|B|C|D|20260101||ADT^A01|1|P|2.3\r', { host: '127.0.0.1', port: 2575 }))
      .rejects.toMatchObject({ code: 'SENDING_PAUSED' });
    expect(netSpy).not.toHaveBeenCalled();
    expect(tlsSpy).not.toHaveBeenCalled();
  });

  it('the email service refuses to send', async () => {
    const emailService = require('../../src/services/email-service');
    await expect(Promise.resolve().then(() => emailService.sendEmail({ to: 'ops@example.com', subject: 's', html: 'h' })))
      .rejects.toMatchObject({ code: 'SENDING_PAUSED' });
  });
});
