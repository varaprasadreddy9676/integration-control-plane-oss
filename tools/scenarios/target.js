'use strict';

const http = require('node:http');
const zlib = require('node:zlib');
const { canonicalHash } = require('./lib/assertions');

function createTargetServer(options = {}) {
  const paths = new Map(Object.entries(options.paths || {}));
  const requests = [];
  let server;

  const handler = async (req, res) => {
    if (req.url === '/__health') return send(res, 200, { ok: true });
    if (req.url === '/__configure' && req.method === 'POST') {
      try {
        const config = JSON.parse(await readBody(req));
        for (const [key, value] of Object.entries(config.paths || {})) paths.set(key, value);
        return send(res, 200, { configured: paths.size });
      } catch { return send(res, 400, { error: 'bad config' }); }
    }
    if (req.url === '/__log' && req.method === 'GET') return send(res, 200, requests);
    const body = await readBody(req).catch(() => Buffer.alloc(0));
    let payloadHash = null;
    try {
      const parsed = JSON.parse(body.toString('utf8'));
      payloadHash = canonicalHash(parsed);
    } catch { /* Non-JSON targets are asserted through their expected status and trace. */ }
    const entry = { at: new Date().toISOString(), method: req.method, url: req.url, headers: req.headers, bodyBytes: body.length, bodyTruncated: body.length > 200000, payloadHash, body: body.toString('utf8').slice(0, 200000) };
    requests.push(entry);
    const pathname = new URL(req.url, 'http://target').pathname;
    const cfg = paths.get(pathname) || { behavior: 'echo' };
    await respond(req, res, cfg, entry);
  };
  server = http.createServer(handler);
  return {
    server,
    requests,
    setPath(pathname, config) { paths.set(pathname, config); },
    listen(port = 0, host = '127.0.0.1') { return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.removeListener('error', reject); resolve(server.address()); }); }); },
    close() { return new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())); },
  };
}

async function respond(req, res, cfg, entry) {
  const behavior = cfg.behavior || 'echo';
  if (cfg.requireHeader) {
    const actual = req.headers[String(cfg.requireHeader.name).toLowerCase()];
    if (actual !== cfg.requireHeader.value) return send(res, cfg.requireHeader.status || 401, { error: 'authentication rejected' });
  }
  if (behavior === 'delay') await wait(cfg.ms || 100);
  if (behavior === 'flaky') {
    const pattern = cfg.pattern || [500, 200];
    cfg.count = (cfg.count || 0) + 1;
    return send(res, pattern[(cfg.count - 1) % pattern.length], { attempt: cfg.count });
  }
  if (behavior === 'status') {
    res.writeHead(cfg.status || 200, { 'content-type': 'application/json', ...(cfg.headers || {}) });
    res.end(cfg.body == null ? '' : JSON.stringify(cfg.body));
    return;
  }
  if (behavior === 'redirect-chain' || behavior === 'redirect-loop') {
    const n = Number(cfg.hops || 3);
    const requestUrl = new URL(req.url, 'http://target');
    const current = Number(requestUrl.searchParams.get('hop') || 0);
    if (behavior === 'redirect-loop') return redirect(res, requestUrl.pathname);
    if (current < n) return redirect(res, `${new URL(req.url, 'http://target').pathname}?hop=${current + 1}`);
    return send(res, 200, { hops: current });
  }
  if (behavior === 'http-1-0') {
    const body = JSON.stringify({ protocol: req.httpVersion, connection: 'close' });
    res.shouldKeepAlive = false;
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' });
    res.end(body); return;
  }
  if (behavior === 'keepalive-churn') {
    const body = JSON.stringify({ connection: 'close' });
    res.shouldKeepAlive = false;
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' });
    res.end(body); return;
  }
  if (behavior === 'reset') { res.socket.destroy(); return; }
  if (behavior === 'malformed-json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{not-json'); return; }
  if (behavior === 'empty') { res.writeHead(cfg.status || 204); res.end(); return; }
  if (behavior === 'binary') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(Buffer.from(cfg.base64 || 'AAEC/w==', 'base64')); return; }
  if (behavior === 'header-echo') return send(res, 200, { headers: req.headers, method: req.method, url: req.url });
  if (behavior === 'gzip') {
    const raw = Buffer.from(typeof cfg.body === 'string' ? cfg.body : JSON.stringify(cfg.body || { compressed: true }));
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    res.end(zlib.gzipSync(raw)); return;
  }
  if (behavior === 'huge' || behavior === 'streamed') {
    const total = Math.min(Number(cfg.bytes || 1024 * 1024), 12 * 1024 * 1024);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': total });
    const block = Buffer.alloc(Math.min(64 * 1024, total), 65);
    for (let sent = 0; sent < total; sent += block.length) res.write(block.subarray(0, Math.min(block.length, total - sent)));
    res.end(); return;
  }
  if (behavior === 'slow-drip') {
    res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
    const chunks = cfg.chunks || ['{"drip":"', 'slow', '"}'];
    for (const chunk of chunks) { res.write(chunk); await wait(cfg.intervalMs || 100); }
    res.end(); return;
  }
  if (behavior === 'reset-mid-body') { res.writeHead(200, { 'content-length': 1000 }); res.write('partial'); res.socket.destroy(); return; }
  if (behavior === 'gzip-bomb') {
    const raw = Buffer.alloc(Math.min(Number(cfg.bytes || 8 * 1024 * 1024), 10 * 1024 * 1024), 65);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync(raw)); return;
  }
  return send(res, cfg.status || 200, { method: req.method, url: req.url, headers: req.headers, body: safeJson(entry.body) });
}

function readBody(req) { return new Promise((resolve, reject) => { const chunks = []; req.on('data', (chunk) => chunks.push(chunk)); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); }); }
function send(res, status, body) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body == null ? '' : JSON.stringify(body)); }
function redirect(res, location) { res.writeHead(302, { location }); res.end(); }
function safeJson(value) { try { return JSON.parse(value); } catch { return value; } }
function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

if (require.main === module) {
  const target = createTargetServer();
  const port = Number(process.env.PORT) || 8787;
  target.listen(port, '0.0.0.0').then(() => process.stdout.write(`scenario target listening on ${port}\n`));
}

module.exports = { createTargetServer };
