'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

const requests = [];
const paths = new Map();
const pathCounts = new Map();

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, 'http://target');
  if (parsed.pathname === '/__log' && req.method === 'GET') {
    const prefix = parsed.searchParams.get('prefix');
    const filtered = prefix ? requests.filter((r) => r.url.startsWith(prefix)) : requests;
    return send(res, 200, filtered);
  }
  if (parsed.pathname === '/__configure' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)).toString());
      for (const [key, value] of Object.entries(body.paths || {})) {
        paths.set(key, value);
        pathCounts.set(key, 0);
      }
      return send(res, 200, { configured: paths.size });
    } catch {
      return send(res, 400, { error: 'invalid config' });
    }
  }
  const body = await readBody(req).catch(() => Buffer.alloc(0));
  const requestId = crypto.randomUUID();
  const row = {
    requestId,
    at: new Date().toISOString(),
    method: req.method,
    url: req.url,
    headers: req.headers,
    body: body.toString('utf8').slice(0, 200000),
    bodyBytes: body.length,
  };
  requests.push(row);
  const config = paths.get(parsed.pathname) || {};
  const callIndex = pathCounts.get(parsed.pathname) || 0;
  pathCounts.set(parsed.pathname, callIndex + 1);
  if (config.behavior === 'delay') {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(config.ms) || 0)));
  }
  if (config.behavior === 'json-array') {
    const count = Math.max(0, Number(config.count) || 0);
    const items = new Array(count);
    for (let i = 0; i < count; i += 1) items[i] = i;
    res.writeHead(Number(config.status) || 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(items));
    return;
  }
  if (config.behavior === 'sequence' && Array.isArray(config.statuses) && config.statuses.length) {
    const idx = Math.min(callIndex, config.statuses.length - 1);
    const status = Number(config.statuses[idx]) || 200;
    return send(res, status, { requestId, attempt: callIndex + 1, accepted: status < 400 });
  }
  send(res, Number(config.status) || 200, { requestId, accepted: (Number(config.status) || 200) < 400 });
});

server.listen(Number(process.env.PORT) || 8787, '0.0.0.0');
