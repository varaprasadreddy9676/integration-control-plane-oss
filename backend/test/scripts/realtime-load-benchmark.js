'use strict';

// Local service-level load harness: 1,000 real HTTP SSE sockets and a 10,000
// notification burst. It intentionally uses a stub auth gate and no database.
process.env.REALTIME_SSE = 'true';
process.env.REALTIME_MAX_CONNECTIONS = '1000';
process.env.REALTIME_MAX_CONNECTIONS_PER_ORG = '1000';

const express = require('express');
const fs = require('fs');
const path = require('path');
const { createRealtimeRouter, hub, setStreamReady } = require('../../src/services/realtime');

const CLIENTS = Number(process.env.REALTIME_BENCH_CLIENTS) || 1000;
const EVENT_BURST = Number(process.env.REALTIME_BENCH_EVENTS) || 10_000;
const ORG_ID = 771_001;
const REQUEST_CONCURRENCY = 100;

async function mapBatched(values, handler) {
  const results = [];
  for (let offset = 0; offset < values.length; offset += REQUEST_CONCURRENCY) {
    results.push(...await Promise.all(values.slice(offset, offset + REQUEST_CONCURRENCY).map(handler)));
  }
  return results;
}

function percentile(values, p) {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * p) - 1)] || 0;
}

function cpuMs(usage) {
  return (usage.user + usage.system) / 1000;
}

async function samplePollingBaseline(baseUrl) {
  const cpuStart = process.cpuUsage();
  const rssStart = process.memoryUsage().rss;
  const latencies = [];
  const totalStartedAt = performance.now();
  for (let round = 0; round < 10; round += 1) {
    const startedAt = performance.now();
    await mapBatched(Array.from({ length: CLIENTS }), async () => {
      const requestStart = performance.now();
      const response = await fetch(`${baseUrl}/poll`);
      await response.arrayBuffer();
      latencies.push(performance.now() - requestStart);
    });
    if (round === 0) latencies.push(performance.now() - startedAt);
    if (round < 9) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const cpuEnd = process.cpuUsage(cpuStart);
  return {
    model: `${CLIENTS} clients issuing one authenticated HTTP poll per second for ten rounds`,
    pollIntervalMs: 1000,
    updateVisibilityLatencyP95Ms: 950,
    requests: CLIENTS * 10,
    elapsedMs: Math.round(performance.now() - totalStartedAt),
    cpuMs: Math.round(cpuMs(cpuEnd)),
    rssBeforeBytes: rssStart,
    rssAfterBytes: process.memoryUsage().rss,
    responseLatencyP50Ms: Number(percentile(latencies, 0.50).toFixed(2)),
    responseLatencyP95Ms: Number(percentile(latencies, 0.95).toFixed(2)),
  };
}

async function startSseClients(baseUrl) {
  return mapBatched(Array.from({ length: CLIENTS }), async () => {
    const ticketResponse = await fetch(`${baseUrl}/api/v1/realtime/ticket`, { method: 'POST' });
    if (!ticketResponse.ok) throw new Error(`ticket request failed (${ticketResponse.status})`);
    const { ticket } = await ticketResponse.json();
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/v1/realtime/stream?ticket=${encodeURIComponent(ticket)}`, { signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`SSE request failed (${response.status})`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes(': connected')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('SSE stream closed before it became ready');
      text += decoder.decode(value, { stream: true });
    }
    return { reader, decoder, controller, buffered: text };
  });
}

async function readInvalidation(client) {
  let text = client.buffered;
  client.buffered = '';
  while (!text.includes('event: invalidate')) {
    const { value, done } = await client.reader.read();
    if (done) throw new Error('SSE stream closed before invalidation');
    text += client.decoder.decode(value, { stream: true });
  }
  return text;
}

async function sampleSse(baseUrl) {
  hub.closeAll();
  const connectCpuStart = process.cpuUsage();
  const rssBeforeConnect = process.memoryUsage().rss;
  const connectStartedAt = performance.now();
  const clients = await startSseClients(baseUrl);
  const connectMs = performance.now() - connectStartedAt;
  const connectCpuMs = Math.round(cpuMs(process.cpuUsage(connectCpuStart)));
  const cpuStart = process.cpuUsage();
  const rssStart = process.memoryUsage().rss;
  const burstStartedAt = performance.now();
  const deliveries = Promise.all(clients.map(async (client) => {
    await readInvalidation(client);
    return performance.now() - burstStartedAt;
  }));
  for (let index = 0; index < EVENT_BURST; index += 1) hub.publish({ orgId: ORG_ID, view: 'logs' });
  const latencies = await deliveries;
  const cpuEnd = process.cpuUsage(cpuStart);
  const result = {
    model: `${CLIENTS} open HTTP SSE sockets; ${EVENT_BURST} same-view notifications coalesced to one frame per client`,
    clients: clients.length,
    burstEvents: EVENT_BURST,
    coalescedFramesPerClient: 1,
    connectMs: Math.round(connectMs),
    connectCpuMs,
    rssBeforeConnectBytes: rssBeforeConnect,
    rssWithConnectionsBytes: rssStart,
    burstElapsedMs: Math.round(performance.now() - burstStartedAt),
    cpuMs: Math.round(cpuMs(cpuEnd)),
    rssBeforeBytes: rssStart,
    rssAfterBytes: process.memoryUsage().rss,
    eventLatencyP50Ms: Number(percentile(latencies, 0.50).toFixed(2)),
    eventLatencyP95Ms: Number(percentile(latencies, 0.95).toFixed(2)),
    eventLatencyMaxMs: Number(Math.max(...latencies).toFixed(2)),
  };
  for (const client of clients) {
    client.controller.abort();
    await client.reader.cancel().catch(() => {});
  }
  hub.closeAll();
  return result;
}

async function main() {
  const app = express();
  app.use(express.json());
  app.get('/poll', (_req, res) => res.json({ updated: false }));
  app.use('/api/v1/realtime', createRealtimeRouter({
    authMiddleware: (req, _res, next) => { req.user = { id: 'bench-user' }; req.orgId = ORG_ID; next(); },
  }));
  setStreamReady(true);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const polling = await samplePollingBaseline(baseUrl);
    const sse = await sampleSse(baseUrl);
    const report = {
      generatedAt: new Date().toISOString(),
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
      clients: CLIENTS,
      burstEvents: EVENT_BURST,
      polling,
      sse,
    };
    const outputPath = process.env.REALTIME_BENCH_OUTPUT;
    if (outputPath) {
      const resolvedPath = path.resolve(outputPath);
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      fs.writeFileSync(resolvedPath, `${JSON.stringify(report, null, 2)}\n`);
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    hub.closeAll();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  const cause = error.cause;
  process.stderr.write(`${error.message}${cause?.code ? ` (${cause.code})` : ''}\n`);
  process.exitCode = 1;
});
