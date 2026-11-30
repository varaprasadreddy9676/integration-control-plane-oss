'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTargetServer } = require('../target');
const { canonicalHash } = require('../lib/assertions');

async function withTarget(paths, fn) {
  const target = createTargetServer({ paths });
  const addr = await target.listen();
  try { await fn(`http://127.0.0.1:${addr.port}`, target); } finally { await target.close(); }
}

test('programmable target delay, status, flaky pattern, and redirect chain', async () => {
  await withTarget({
    '/delay': { behavior: 'delay', ms: 20 },
    '/status': { behavior: 'status', status: 418 },
    '/flaky': { behavior: 'flaky', pattern: [503, 200] },
    '/redirect': { behavior: 'redirect-chain', hops: 2 },
    '/loop': { behavior: 'redirect-loop' },
  }, async (base) => {
    let start = Date.now(); assert.equal((await fetch(`${base}/delay`)).status, 200); assert.ok(Date.now() - start >= 15);
    assert.equal((await fetch(`${base}/status`)).status, 418);
    const flaky = await fetch(`${base}/flaky`); assert.equal(flaky.status, 503);
    assert.equal((await fetch(`${base}/flaky`)).status, 200);
    assert.equal((await fetch(`${base}/redirect`)).status, 200);
    assert.equal((await (await fetch(`${base}/redirect`)).json()).hops, 2);
    await assert.rejects(fetch(`${base}/loop`), (error) => /redirect count exceeded/i.test(error.cause?.message || error.message));
  });
});

test('programmable target gzip, malformed JSON, reset, empty, binary, slow-drip and log', async () => {
  await withTarget({
    '/gzip': { behavior: 'gzip', body: { compressed: true } },
    '/bad': { behavior: 'malformed-json' },
    '/reset': { behavior: 'reset' },
    '/empty': { behavior: 'empty' },
    '/binary': { behavior: 'binary' },
    '/drip': { behavior: 'slow-drip', intervalMs: 1, chunks: ['a', 'b'] },
    '/mid': { behavior: 'reset-mid-body' },
  }, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/gzip`)).json(), { compressed: true });
    assert.equal(await (await fetch(`${base}/bad`)).text(), '{not-json');
    await assert.rejects(fetch(`${base}/reset`));
    assert.equal((await fetch(`${base}/empty`)).status, 204);
    assert.equal((await (await fetch(`${base}/binary`)).arrayBuffer()).byteLength, 4);
    assert.equal(await (await fetch(`${base}/drip`)).text(), 'ab');
    await assert.rejects(fetch(`${base}/mid`));
    const log = await (await fetch(`${base}/__log`)).json(); assert.ok(log.length >= 7);
  });
});

test('target keeps an exact canonical payload hash when its displayed body is truncated', async () => {
  const payload = { data: 'x'.repeat(250_000), nested: { b: 2, a: 1 } };
  await withTarget({}, async (base) => {
    await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const [entry] = await (await fetch(`${base}/__log`)).json();
    assert.equal(entry.bodyTruncated, true);
    assert.ok(entry.body.length < JSON.stringify(payload).length);
    assert.equal(entry.payloadHash, canonicalHash(payload));
  });
});
