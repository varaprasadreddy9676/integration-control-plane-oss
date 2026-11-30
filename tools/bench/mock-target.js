#!/usr/bin/env node
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

function parseArgs(argv) {
  const out = { port: Number(process.env.PORT || 8099), latencyMs: 0, errorRate: 0, timeoutRate: 0, timeoutMs: 30000 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  for (const key of ['port', 'latencyMs', 'timeoutMs']) out[key] = Number(out[key]);
  for (const key of ['errorRate', 'timeoutRate']) out[key] = Number(out[key]);
  for (const key of ['errorRate', 'timeoutRate']) if (!Number.isFinite(out[key]) || out[key] < 0 || out[key] > 1) throw new Error(`${key} must be between 0 and 1`);
  if (out.errorRate + out.timeoutRate > 1) throw new Error('errorRate + timeoutRate must not exceed 1');
  return out;
}

const opts = parseArgs(process.argv.slice(2));
const stats = { received: 0, succeeded: 0, failed: 0, timedOut: 0, startedAt: new Date().toISOString() };
const log = [];
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') return res.writeHead(200).end('ok');
  if (req.method === 'GET' && req.url === '/stats') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(stats));
  if (req.method === 'GET' && req.url === '/__log') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ events: log, stats }));
  if (req.method === 'DELETE' && req.url === '/__log') { log.length = 0; Object.assign(stats, { received: 0, succeeded: 0, failed: 0, timedOut: 0 }); return res.writeHead(204).end(); }
  stats.received += 1;
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
  const id = body.id || body.payload?.id || body.benchId || null;
  const receivedAt = new Date().toISOString();
  const pathSlow = req.url === '/slow';
  const record = { id, receivedAt, path: req.url, status: null };
  log.push(record);
  const shouldTimeout = Math.random() < opts.timeoutRate;
  if (shouldTimeout) {
    stats.timedOut += 1;
    record.status = 'timeout';
    setTimeout(() => { if (!res.destroyed) res.destroy(); }, opts.timeoutMs).unref();
    return;
  }
  const fail = Math.random() < opts.errorRate / Math.max(Number.EPSILON, 1 - opts.timeoutRate);
  const respond = () => {
    if (res.destroyed) return;
    record.status = fail ? 500 : 200;
    if (fail) { stats.failed += 1; return res.writeHead(500, { 'content-type': 'application/json' }).end('{"ok":false}'); }
    stats.succeeded += 1;
    res.writeHead(200, { 'content-type': 'application/json', 'x-bench-request-id': crypto.randomUUID() }).end('{"ok":true}');
  };
  const latency = pathSlow ? Math.max(opts.latencyMs, 1000) : opts.latencyMs;
  if (latency > 0) setTimeout(respond, latency); else respond();
  });
});
server.listen(opts.port, '0.0.0.0', () => process.stdout.write(`mock-target listening on ${opts.port}\n`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
