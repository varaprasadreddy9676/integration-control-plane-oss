'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../config');
// Local seed traffic to the same instance; this script is never run as a delivery worker.
require('../config');
const mongodb = require('../mongodb');
const data = require('../data');
const eventSourceData = require('../data/event-sources');

const ORG_CODE = 'demo-sample';
const DOMAIN = String(process.env.DEMO_DOMAIN || '').trim();
const EMAIL = String(process.env.DEMO_VIEWER_EMAIL || (DOMAIN ? `demo@${DOMAIN}` : 'demo@example.com')).trim().toLowerCase();
const REFRESH = process.argv.includes('--refresh-traffic');
const CHECK_ONLY = process.argv.includes('--check');

const examples = [
  {
    name: 'Order confirmation', type: 'order.created', direction: 'OUTBOUND',
    targetUrl: 'http://demo.invalid/demo-target/echo', httpMethod: 'POST', retryCount: 3,
    transformationMode: 'SCRIPT', transformation: { script: 'return { orderId: payload.orderId, total: payload.total, currency: payload.currency };' },
  },
  {
    name: 'Payment recovery', type: 'payment.failed', direction: 'OUTBOUND',
    targetUrl: 'http://demo.invalid/demo-target/flaky?fail=2', httpMethod: 'POST', retryCount: 3,
    transformationMode: 'SCRIPT', transformation: { script: 'return { paymentId: payload.paymentId, reason: payload.reason, retryable: true };' },
  },
  {
    name: 'Shipment updates', type: 'shipment.updated', direction: 'OUTBOUND',
    targetUrl: 'http://demo.invalid/demo-target/slow?ms=250', httpMethod: 'POST', retryCount: 2,
    transformationMode: 'SCRIPT', transformation: { script: 'return { shipmentId: payload.shipmentId, status: payload.status };' },
  },
  {
    name: 'Unresolved payment failures', type: 'payment.unrecoverable', direction: 'OUTBOUND',
    targetUrl: 'http://demo.invalid/demo-target/flaky?fail=3', httpMethod: 'POST', retryCount: 0,
    transformationMode: 'SCRIPT', transformation: { script: 'return { paymentId: payload.paymentId, reason: payload.reason };' },
  },
  {
    name: 'Order status intake', type: 'order.status.requested', direction: 'INBOUND',
    targetUrl: 'http://demo.invalid/demo-target/echo', httpMethod: 'POST',
    transformationMode: 'NONE',
  },
];

async function seedOrganization(db) {
  let org = await db.collection('organizations').findOne({ code: ORG_CODE });
  if (!org) org = await data.createOrganization({ name: 'Northwind Demo', code: ORG_CODE, tags: ['sample', 'read-only'] });
  return org;
}

async function seedViewer(orgId) {
  const existing = await data.getUserByEmail(EMAIL);
  if (existing) {
    if (existing.role !== 'VIEWER' || Number(existing.orgId) !== Number(orgId)) {
      throw new Error('Configured demo viewer email belongs to a different account; refusing to modify it');
    }
    return existing;
  }
  const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 12);
  return data.createUser({ email: EMAIL, name: 'Demo Viewer', passwordHash, role: 'VIEWER', orgId, isActive: true });
}

async function seedIntegrations(orgId) {
  const existing = await data.listIntegrations(orgId);
  const byName = new Map(existing.map((item) => [item.name, item]));
  for (const example of examples) {
    if (byName.has(example.name)) continue;
    await data.addIntegration(orgId, {
      ...example,
      orgId,
      galleryExampleId: 'demo-viewer',
      isActive: true,
      outgoingAuthType: 'NONE',
      retryDelayMs: 1000,
      timeoutMs: 5000,
      ...(example.direction === 'INBOUND' ? { inboundAuthType: 'NONE' } : {}),
    });
  }
  return data.listIntegrations(orgId);
}

async function seedLookup(orgId) {
  const lookups = await data.listLookups(orgId);
  if (lookups.some((item) => item.type === 'shipping-status' && item.source?.key === 'IN_TRANSIT')) return;
  await data.addLookup(orgId, {
    type: 'shipping-status', source: { key: 'IN_TRANSIT', label: 'In transit' },
    target: { code: 'MOVING', label: 'On the way' }, description: 'Maps sample carrier statuses to the commerce model',
  });
}

async function seedScheduledJob(db, orgId) {
  const jobs = db.collection('integration_configs');
  if (await jobs.findOne({ orgId, name: 'Daily sample order summary', direction: 'SCHEDULED' })) return;
  const admin = await db.collection('users').findOne({ role: 'SUPER_ADMIN', isActive: { $ne: false } });
  if (!admin) throw new Error('An active administrator is required to seed the scheduled job');
  const token = jwt.sign({ sub: admin._id.toString(), email: admin.email, role: 'SUPER_ADMIN', orgId: null }, config.security?.jwtSecret, { expiresIn: '5m' });
  const response = await fetch(`http://127.0.0.1:${config.port}${config.api.basePrefix}/scheduled-jobs?orgId=${orgId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      name: 'Daily sample order summary',
      eventType: 'order.created',
      schedule: { type: 'INTERVAL', intervalMs: 86_400_000 },
      dataSource: { type: 'API', url: 'http://demo.invalid/demo-target/echo', method: 'POST' },
      destinationType: 'HTTP_API',
      targetUrl: 'http://demo.invalid/demo-target/echo',
      httpMethod: 'POST',
      transformationMode: 'SCRIPT',
      transformation: { script: 'return { generatedAt: new Date().toISOString(), data: payload };' },
      isActive: true,
    }),
  });
  if (!response.ok) throw new Error(`Scheduled job API returned ${response.status}`);
}

async function sendTraffic(orgId) {
  const samples = [
    ['order.created', { orderId: 'ORD-1042', total: 128.5, currency: 'USD', customer: { tier: 'gold' } }],
    ['payment.failed', { paymentId: 'PAY-2071', amount: 48.25, reason: 'Temporary processor timeout' }],
    ['shipment.updated', { shipmentId: 'SHP-3308', status: 'IN_TRANSIT', carrier: 'ParcelCo' }],
    ['order.created', { orderId: 'ORD-1043', total: 74.0, currency: 'USD', customer: { tier: 'standard' } }],
    ['payment.unrecoverable', { paymentId: 'PAY-2080', amount: 19.5, reason: 'Issuer unavailable' }],
  ];
  const nonce = REFRESH ? new Date().toISOString().replace(/\D/g, '') : 'initial';
  for (let index = 0; index < samples.length; index += 1) {
    const [eventType, payload] = samples[index];
    const eventPayload = REFRESH ? { ...payload, demoBatch: nonce } : payload;
    await eventSourceData.enqueuePushEvent({
    orgId, eventId: `demo-${nonce}-${index + 1}`, eventType,
      payload: eventPayload, source: 'http_push',
    });
  }
}

async function checkSeed(db) {
  const org = await db.collection('organizations').findOne({ code: ORG_CODE });
  const user = await data.getUserByEmail(EMAIL);
  if (!org || !user || user.role !== 'VIEWER' || user.isActive === false || Number(user.orgId) !== Number(org.orgId)) {
    throw new Error('Seeded demo organization or active VIEWER user is missing or invalid');
  }
  const integrations = await data.listIntegrations(org.orgId);
  if (integrations.length < examples.length || integrations.some((integration) => !String(integration.targetUrl || '').startsWith('http://demo.invalid/'))) {
    throw new Error('Seeded demo integrations are missing or use a non-demo target');
  }
  process.stdout.write(JSON.stringify({ orgId: org.orgId, userRole: user.role, integrations: integrations.length }) + '\n');
}

async function main() {
  await mongodb.connect();
  try {
    const db = await mongodb.getDbSafe();
    if (CHECK_ONLY) return await checkSeed(db);
    const org = await seedOrganization(db);
    await seedViewer(org.orgId);
    await seedIntegrations(org.orgId);
    await seedLookup(org.orgId);
    await seedScheduledJob(db, org.orgId);
    const integrations = await data.listIntegrations(org.orgId);
    await eventSourceData.upsertConfig(org.orgId, { type: 'http_push', config: {} });
    if (REFRESH || !(await db.collection('event_source_configs').findOne({ orgId: org.orgId, type: 'http_push', isActive: true, seededTraffic: true }))) {
      await sendTraffic(org.orgId);
      await db.collection('event_source_configs').updateOne({ orgId: org.orgId }, { $set: { seededTraffic: true } });
    }
    process.stdout.write(JSON.stringify({ orgId: org.orgId, organization: org.name, email: EMAIL, integrations: integrations.length, trafficQueued: REFRESH ? 5 : 'seeded-once' }) + '\n');
  } finally {
    await mongodb.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`Demo organization seed failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { ORG_CODE, EMAIL, examples, seedOrganization, seedViewer, seedIntegrations, seedLookup, seedScheduledJob, sendTraffic, checkSeed };
