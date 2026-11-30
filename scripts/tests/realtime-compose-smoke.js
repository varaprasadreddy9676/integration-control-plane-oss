'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

const api = process.env.API_BASE_URL || 'http://127.0.0.1:6243';
const setupCodeFile = process.env.SETUP_CODE_FILE;

async function request(path, options = {}) {
  const response = await fetch(`${api}/api/v1${path}`, options);
  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    throw new Error(`${path} returned HTTP ${response.status}${errorBody.code ? ` (${errorBody.code})` : ''}`);
  }
  return response;
}

async function post(path, body, token) {
  const response = await request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function main() {
  const suffix = crypto.randomBytes(5).toString('hex');
  let adminResult;
  let organizationStatus = null;
  let orgId;
  if (process.env.SMOKE_REUSE_ADMIN === 'true') {
    if (!process.env.SMOKE_ADMIN_EMAIL || !process.env.SMOKE_ADMIN_PASSWORD || !process.env.SMOKE_ORG_ID) {
      throw new Error('Reuse mode requires the temporary admin credentials and organization id');
    }
    adminResult = await post('/auth/login', {
      email: process.env.SMOKE_ADMIN_EMAIL,
      password: process.env.SMOKE_ADMIN_PASSWORD,
    });
    if (adminResult.status !== 200 || !adminResult.body.accessToken) throw new Error(`Admin login returned HTTP ${adminResult.status}`);
    orgId = Number(process.env.SMOKE_ORG_ID);
  } else {
    const loopbackSetup = process.env.SMOKE_LOOPBACK_SETUP === 'true';
    const setupCode = loopbackSetup ? '' : (setupCodeFile ? fs.readFileSync(setupCodeFile, 'utf8') : fs.readFileSync(0, 'utf8')).trim();
    if (!loopbackSetup && !setupCode) throw new Error('Setup code input is empty');
    adminResult = await post('/setup/admin', {
      name: 'Replica Set Smoke Admin',
      email: process.env.SMOKE_ADMIN_EMAIL || `replset-smoke-${suffix}@example.invalid`,
      password: process.env.SMOKE_ADMIN_PASSWORD || `Smoke-${crypto.randomBytes(18).toString('hex')}!aA1`,
      ...(setupCode ? { setupCode } : {}),
    });
    if (adminResult.status !== 201 || !adminResult.body.accessToken) throw new Error(`Setup admin returned HTTP ${adminResult.status}`);
    const organizationResult = await post('/setup/organization', { name: `Replica Set Smoke ${suffix}` }, adminResult.body.accessToken);
    organizationStatus = organizationResult.status;
    if (organizationResult.status !== 201) throw new Error(`Setup organization returned HTTP ${organizationResult.status}`);
    orgId = organizationResult.body.org?.orgId;
    if (!orgId) throw new Error('First organization response did not include an orgId');
  }

  const ticketResult = await post(`/realtime/ticket?orgId=${encodeURIComponent(orgId)}`, {}, adminResult.body.accessToken);
  if (ticketResult.status !== 200 || !ticketResult.body.ticket) throw new Error(`Ticket request returned HTTP ${ticketResult.status}`);
  const streamResponse = await request(`/realtime/stream?ticket=${encodeURIComponent(ticketResult.body.ticket)}`, {
    headers: { Accept: 'text/event-stream' },
  });
  if (!streamResponse.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('Realtime stream did not return text/event-stream');
  }

  const reader = streamResponse.body.getReader();
  let timeout;
  let firstChunk;
  try {
    firstChunk = await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('SSE stream did not open within 5 seconds')), 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
  await reader.cancel();
  const initialFrame = new TextDecoder().decode(firstChunk.value || new Uint8Array());
  if (!initialFrame.includes(': connected')) throw new Error('SSE stream opened without its connected marker');

  console.log(JSON.stringify({
    result: 'pass',
    adminAuthentication: adminResult.status,
    organization: organizationStatus,
    organizationId: orgId,
    ticket: ticketResult.status,
    stream: streamResponse.status,
    sseOpened: true,
  }));
}

main().catch((error) => {
  console.error(JSON.stringify({ result: 'fail', error: error.message }));
  process.exitCode = 1;
});
