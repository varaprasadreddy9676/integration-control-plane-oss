'use strict';

const http = require('http');

const xml = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/xml' }); res.end(`<?xml version="1.0"?>${body}`); };
const fail = (res, status, code) => xml(res, status, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`);

/** Enough of the S3 protocol to run backups against: one bucket, path-style, single and multi-part uploads. */
async function startFakeS3({ bucket = 'my-backups', accessKeyId = 'AKIATEST' } = {}) {
  const objects = new Map();
  const uploads = new Map();
  const state = { objects, uploads, partUploads: 0, denyDelete: false };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://s3');
    const [, inBucket, ...rest] = decodeURIComponent(url.pathname).split('/');
    const key = rest.join('/');
    if (!String(req.headers.authorization).includes(`Credential=${accessKeyId}/`)) return fail(res, 403, 'InvalidAccessKeyId');
    if (inBucket !== bucket) return fail(res, 404, 'NoSuchBucket');
    const uploadId = url.searchParams.get('uploadId');
    if (req.method === 'POST' && url.searchParams.has('uploads')) {
      const id = `u${uploads.size + 1}`;
      uploads.set(id, new Map());
      return xml(res, 200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (req.method === 'POST' && uploadId) {
      const parts = [...uploads.get(uploadId).entries()].sort((a, b) => a[0] - b[0]).map(([, part]) => part);
      objects.set(key, { body: Buffer.concat(parts), at: new Date() });
      uploads.delete(uploadId);
      return xml(res, 200, `<CompleteMultipartUploadResult><Key>${key}</Key><ETag>"x"</ETag></CompleteMultipartUploadResult>`);
    }
    if (req.method === 'PUT') {
      if (uploadId) { uploads.get(uploadId)?.set(Number(url.searchParams.get('partNumber')), body); state.partUploads += 1; }
      else objects.set(key, { body, at: new Date() });
      res.writeHead(200, { etag: '"x"' });
      return res.end();
    }
    if (req.method === 'DELETE') {
      if (uploadId) uploads.delete(uploadId);
      else if (state.denyDelete) return fail(res, 403, 'AccessDenied');
      else objects.delete(key);
      res.writeHead(204);
      return res.end();
    }
    if (!key) {
      const prefix = url.searchParams.get('prefix') || '';
      const rows = [...objects].filter(([name]) => name.startsWith(prefix))
        .map(([name, o]) => `<Contents><Key>${name}</Key><Size>${o.body.length}</Size><LastModified>${o.at.toISOString()}</LastModified></Contents>`);
      return xml(res, 200, `<ListBucketResult><IsTruncated>false</IsTruncated>${rows.join('')}</ListBucketResult>`);
    }
    if (!objects.has(key)) return fail(res, 404, 'NoSuchKey');
    res.writeHead(200, { 'content-length': objects.get(key).body.length });
    return res.end(objects.get(key).body);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { ...state, state, endpoint: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

module.exports = { startFakeS3 };
