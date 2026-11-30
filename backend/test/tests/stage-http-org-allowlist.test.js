'use strict';

const { checkUrl } = require('../../src/stages/http/destination-policy');
const { request: stageRequest } = require('../../src/stages/http/client');
const http = require('http');

describe('stage HTTP organization allowlist', () => {
  it('permits an organization allowlisted private host', () => {
    expect(checkUrl('http://stage-runner:8080/health', { allowPrivate: true }).ok).toBe(true);
  });
  it.each(['http://10.0.0.1/', 'http://169.254.169.254/latest/meta-data/'])('blocks private destinations without an allowlist: %s', (url) => {
    expect(checkUrl(url).ok).toBe(false);
  });

  it('uses an org allowlist for the stage HTTP call and still blocks metadata redirects', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const resolve = async (hostname) => hostname === 'stage-runner' ? ['127.0.0.1'] : [];
    try {
      await expect(stageRequest({ url: `http://stage-runner:${port}/`, policy: { allowHosts: ['stage-runner'] }, resolve })).resolves.toMatchObject({ status: 200, body: '{"ok":true}' });
      await expect(stageRequest({ url: `http://stage-runner:${port}/`, resolve })).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
      await expect(stageRequest({ url: `http://stage-runner:${port}/redirect`, policy: { allowHosts: ['stage-runner'] }, resolve })).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
    } finally {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
