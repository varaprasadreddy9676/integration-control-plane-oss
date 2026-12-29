'use strict';

const http = require('http');

/** Just enough of Azure Blob Storage for the backup tests: one container, `backups`. Keys are not checked. */
async function startFakeAzure() {
  const objects = new Map();
  const blocks = new Map();
  const state = { blockUploads: 0, denyDelete: false, silent: false };
  const server = http.createServer(async (req, res) => {
    const parts = [];
    try { for await (const chunk of req) parts.push(chunk); } catch { return; }
    if (state.silent) return;
    const body = Buffer.concat(parts);
    const url = new URL(req.url, 'http://x');
    const [, , container, ...rest] = decodeURIComponent(url.pathname).split('/');
    const name = rest.join('/');
    const comp = url.searchParams.get('comp');
    const fail = (status, code) => { res.writeHead(status, { 'x-ms-error-code': code, 'content-type': 'application/xml' }); res.end(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}\nRequestId:1</Message></Error>`); };
    const at = () => ({ etag: '"1"', 'last-modified': new Date().toUTCString() });
    if (container !== 'backups') return fail(404, 'ContainerNotFound');
    if (comp === 'list') {
      const prefix = url.searchParams.get('prefix') || '';
      const found = [...objects].filter(([key]) => key.startsWith(prefix));
      res.writeHead(200, { 'content-type': 'application/xml' });
      return res.end(`<?xml version="1.0"?><EnumerationResults><Blobs>${found.map(([key, v]) => `<Blob><Name>${key}</Name><Properties><Last-Modified>${v.at.toUTCString()}</Last-Modified><Content-Length>${v.body.length}</Content-Length></Properties></Blob>`).join('')}</Blobs><NextMarker/></EnumerationResults>`);
    }
    if (req.method === 'PUT' && comp === 'block') {
      state.blockUploads += 1;
      blocks.set(url.searchParams.get('blockid'), body);
      res.writeHead(201); return res.end();
    }
    if (req.method === 'PUT') {
      const whole = comp === 'blocklist' ? Buffer.concat([...body.toString().matchAll(/<Latest>(.*?)<\/Latest>/g)].map((m) => blocks.get(m[1]))) : body;
      objects.set(name, { body: whole, at: new Date() });
      res.writeHead(201, at()); return res.end();
    }
    const stored = objects.get(name);
    if (!stored) return fail(404, 'BlobNotFound');
    if (req.method === 'DELETE') {
      if (state.denyDelete) return fail(403, 'AuthorizationFailure');
      objects.delete(name); res.writeHead(202); return res.end();
    }
    res.writeHead(200, { ...at(), 'content-length': stored.body.length, 'x-ms-blob-type': 'BlockBlob' });
    return res.end(req.method === 'HEAD' ? undefined : stored.body);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    endpoint: `http://127.0.0.1:${server.address().port}/devstoreaccount1`, objects, state,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

module.exports = { startFakeAzure };
