'use strict';

/**
 * Issue #35: Drafts on revisions extended to inbound, scheduled data, and scheduled script jobs.
 *
 * Acceptance tests:
 *  - Round-trip save -> simulate -> publish preserves advanced settings for inbound, scheduled data, and script jobs
 *  - Saving a draft never mutates the live integration (only Publish does)
 *  - Script job environment variables use Unset / Stored / Replaced / Removed states and never round-trip masks
 *  - Two parallel destinations keep permanent destination ids after reorder
 */

const { ObjectId } = require('mongodb');

const ORG_ID = 7;

function matchFilter(doc, filter) {
  return Object.entries(filter || {}).every(([key, cond]) => {
    if (key === '$or') return cond.some((sub) => matchFilter(doc, sub));
    const value = doc[key];
    if (cond && typeof cond === 'object' && !(cond instanceof ObjectId) && !(cond instanceof Date)) {
      if ('$lte' in cond) return value <= cond.$lte;
      if ('$in' in cond) return cond.$in.some((item) => String(item) === String(value));
      if ('$ne' in cond) return String(value) !== String(cond.$ne);
      if ('$regex' in cond) return new RegExp(cond.$regex).test(String(value || ''));
    }
    if (value instanceof Date && cond instanceof Date) return value.getTime() === cond.getTime();
    return String(value) === String(cond);
  });
}

function cloneDoc(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof ObjectId) return new ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(cloneDoc);
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = cloneDoc(v);
  return out;
}

function makeCollection(name) {
  const docs = [];
  return {
    name,
    docs,
    async findOne(filter) {
      const found = docs.find((d) => matchFilter(d, filter));
      return found ? cloneDoc(found) : null;
    },
    find(filter, options = {}) {
      let rows = docs.filter((d) => matchFilter(d, filter));
      const cursor = {
        sort(spec) {
          const [[key, dir]] = Object.entries(spec);
          rows = [...rows].sort((a, b) => {
            const av = a[key] ?? '';
            const bv = b[key] ?? '';
            if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
            return String(av).localeCompare(String(bv)) * dir;
          });
          return cursor;
        },
        limit(n) {
          rows = rows.slice(0, n);
          return cursor;
        },
        async toArray() {
          return rows.map((r) => {
            const copy = cloneDoc(r);
            if (options.projection) {
              for (const [k, v] of Object.entries(options.projection)) {
                if (v === 0) delete copy[k];
              }
            }
            return copy;
          });
        },
      };
      return cursor;
    },
    async countDocuments(filter) {
      return docs.filter((d) => matchFilter(d, filter)).length;
    },
    aggregate() {
      return { toArray: async () => [] };
    },
    async insertOne(doc) {
      if (name === 'integration_revisions' && docs.some((d) => String(d.integrationId) === String(doc.integrationId) && d.revision === doc.revision)) {
        const err = new Error('E11000 duplicate key');
        err.code = 11000;
        throw err;
      }
      if (name === 'integration_drafts' && docs.some((d) => String(d.integrationId) === String(doc.integrationId))) {
        const err = new Error('E11000 duplicate draft');
        err.code = 11000;
        throw err;
      }
      const stored = { _id: doc._id || new ObjectId(), ...cloneDoc(doc) };
      docs.push(stored);
      return { insertedId: stored._id };
    },
    async insertMany(items) {
      for (const item of items) await this.insertOne(item);
      return { insertedCount: items.length };
    },
    async updateOne(filter, update, options = {}) {
      const idx = docs.findIndex((d) => matchFilter(d, filter));
      if (idx === -1) {
        if (options.upsert) {
          const base = {};
          for (const [k, v] of Object.entries(filter || {})) {
            if (!k.startsWith('$') && (typeof v !== 'object' || v === null || v instanceof ObjectId || v instanceof Date)) base[k] = v;
          }
          const created = { _id: new ObjectId(), ...base, ...(update.$setOnInsert ? cloneDoc(update.$setOnInsert) : {}), ...(update.$set ? cloneDoc(update.$set) : {}) };
          docs.push(created);
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }
        return { matchedCount: 0, modifiedCount: 0 };
      }
      const doc = docs[idx];
      if (update.$set) Object.assign(doc, cloneDoc(update.$set));
      if (update.$unset) {
        for (const key of Object.keys(update.$unset)) delete doc[key];
      }
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async replaceOne(filter, replacement) {
      const idx = docs.findIndex((d) => matchFilter(d, filter));
      if (idx === -1) return { matchedCount: 0, modifiedCount: 0 };
      docs[idx] = cloneDoc(replacement);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async findOneAndUpdate(filter, update, options = {}) {
      const idx = docs.findIndex((d) => matchFilter(d, filter));
      if (idx === -1) return { value: null };
      const doc = docs[idx];
      const before = cloneDoc(doc);
      if (update.$set) Object.assign(doc, cloneDoc(update.$set));
      if (update.$unset) {
        for (const key of Object.keys(update.$unset)) delete doc[key];
      }
      return { value: options.returnDocument === 'after' ? cloneDoc(doc) : before };
    },
    async deleteOne(filter) {
      const idx = docs.findIndex((d) => matchFilter(d, filter));
      if (idx === -1) return { deletedCount: 0 };
      docs.splice(idx, 1);
      return { deletedCount: 1 };
    },
    async deleteMany(filter) {
      const before = docs.length;
      for (let i = docs.length - 1; i >= 0; i -= 1) {
        if (matchFilter(docs[i], filter)) docs.splice(i, 1);
      }
      return { deletedCount: before - docs.length };
    },
  };
}

let collections;
const getCollection = (name) => {
  if (!collections[name]) collections[name] = makeCollection(name);
  return collections[name];
};
const mockDb = { collection: getCollection };

const mockScheduler = {
  scheduleJob: jest.fn(),
  unscheduleJob: jest.fn(),
};

const mockObjectId = ObjectId;
jest.mock('../../src/mongodb', () => ({
  getDb: async () => mockDb,
  getDbSafe: async () => mockDb,
  ObjectId: mockObjectId,
  toObjectId: (value) => (value instanceof mockObjectId ? value : mockObjectId.isValid(value) ? new mockObjectId(value) : null),
}));

jest.mock('../../src/services/destination-http-client', () => ({
  getOrgDestinationPolicy: async () => ({ allowHosts: ['partner.example.test', 'warehouse.example.test', 'billing.example.test'] }),
}));

jest.mock('../../src/utils/url-check', () => ({
  validateTargetUrl: (url) => ({ valid: typeof url === 'string' && url.startsWith('https://'), reason: 'Invalid URL' }),
}));

jest.mock('../../src/processor/scheduled-job-worker', () => ({
  getScheduledJobWorker: () => mockScheduler,
}));

jest.mock('../../src/services/node-script-runner', () => ({
  normalizeDependencies: (deps) => {
    if (!deps) return {};
    if (Array.isArray(deps)) {
      const out = {};
      for (const item of deps) {
        if (item?.name) out[item.name] = item.version || 'latest';
      }
      return out;
    }
    return { ...deps };
  },
  validateDependencies: () => ({ valid: true, errors: [] }),
}));

jest.mock('../../src/config', () => ({
  security: { allowNodeProcessJobs: true },
}));

const drafts = require('../../src/data/integration-drafts');
const draftService = require('../../src/services/integration-draft-service');
const revisions = require('../../src/data/integration-revisions');
const gatewaySecrets = require('../../src/services/gateway-secrets');

beforeEach(() => {
  collections = {};
  mockScheduler.scheduleJob.mockClear();
  mockScheduler.unscheduleJob.mockClear();
});

describe('drafts on revisions: inbound, scheduled data, script job (#35)', () => {
  test('inbound round-trip preserves advanced settings and leaves live untouched until publish', async () => {
    const id = new ObjectId();
    await getCollection('integration_configs').insertOne({
      _id: id,
      orgId: ORG_ID,
      direction: 'INBOUND',
      name: 'Lab order intake',
      type: 'LAB_ORDER_IN',
      actionType: 'HTTP',
      targetUrl: 'https://partner.example.test/orders',
      httpMethod: 'POST',
      inboundAuthType: 'API_KEY',
      inboundAuthConfig: { headerName: 'X-Caller-Key', value: 'caller-secret-1' },
      outgoingAuthType: 'BEARER',
      outgoingAuthConfig: { token: 'partner-token-1' },
      requestPolicy: {
        allowedBrowserOrigins: ['https://caller.example.test'],
        allowedIpCidrs: [],
        rateLimit: { enabled: true, maxRequests: 50, windowSeconds: 60 },
      },
      maxInboundFileSizeMb: 12,
      lookups: [{ type: 'FACILITY', sourceField: 'code', targetField: 'facilityName' }],
      requestTransformation: { mode: 'SCRIPT', script: 'return { order: payload.id };' },
      responseTransformation: { mode: 'SCRIPT', script: 'return { accepted: true, ref: response.id };' },
      isActive: true,
      liveRevision: 1,
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    await revisions.ensureBaselineRevision(ORG_ID, id);

    const saved = await draftService.saveDraft(ORG_ID, String(id), {
      changes: { description: 'Updated intake description', timeoutMs: 8000 },
    });
    expect(saved.conflict).toBe(false);

    const liveBefore = await getCollection('integration_configs').findOne({ _id: id, orgId: ORG_ID });
    expect(liveBefore.description).toBeUndefined();
    expect(liveBefore.timeoutMs).toBeUndefined();

    const sim = await draftService.simulateDraft(ORG_ID, String(id), { sample: { id: 'ORD-100' } });
    expect(sim.passed).toBe(true);
    expect(sim.declaration.kind).toBe('simulation');
    expect(sim.declaration.networkEffects).toBe('none');

    const pub = await draftService.publishDraft(ORG_ID, String(id), {
      expectedRevision: 1,
      expectedDraftVersion: saved.draft.version,
    });
    expect(pub.published).toBe(true);

    const liveAfter = await getCollection('integration_configs').findOne({ _id: id, orgId: ORG_ID });
    expect(liveAfter.description).toBe('Updated intake description');
    expect(liveAfter.timeoutMs).toBe(8000);
    expect(liveAfter.requestPolicy).toEqual({
      allowedBrowserOrigins: ['https://caller.example.test'],
      allowedIpCidrs: [],
      rateLimit: { enabled: true, maxRequests: 50, windowSeconds: 60 },
    });
    expect(liveAfter.maxInboundFileSizeMb).toBe(12);
    expect(liveAfter.lookups).toHaveLength(1);
    expect(liveAfter.requestTransformation.script).toBe('return { order: payload.id };');
    expect(liveAfter.responseTransformation.script).toBe('return { accepted: true, ref: response.id };');
    expect(liveAfter.inboundAuthConfig.value).toBe('caller-secret-1');
    expect(liveAfter.outgoingAuthConfig.token).toBe('partner-token-1');
  });

  test('inbound validation rejects duplicate type in same org', async () => {
    const idA = new ObjectId();
    const idB = new ObjectId();
    await getCollection('integration_configs').insertMany([
      {
        _id: idA,
        orgId: ORG_ID,
        direction: 'INBOUND',
        name: 'First intake',
        type: 'DUP_TYPE',
        actionType: 'HTTP',
        targetUrl: 'https://partner.example.test/a',
        isActive: true,
        liveRevision: 1,
        updatedAt: new Date(),
      },
      {
        _id: idB,
        orgId: ORG_ID,
        direction: 'INBOUND',
        name: 'Second intake',
        type: 'OTHER_TYPE',
        actionType: 'HTTP',
        targetUrl: 'https://partner.example.test/b',
        isActive: true,
        liveRevision: 1,
        updatedAt: new Date(),
      },
    ]);
    await revisions.ensureBaselineRevision(ORG_ID, idB);

    await draftService.saveDraft(ORG_ID, String(idB), { changes: { type: 'DUP_TYPE' } });
    const review = await draftService.reviewDraft(ORG_ID, String(idB));
    expect(review.validation.valid).toBe(false);
    expect(review.validation.errors.some((e) => e.path === 'type')).toBe(true);
  });

  test('scheduled data job round-trip validates cron, preserves query/destination, and computes next 3 runs', async () => {
    const id = new ObjectId();
    await getCollection('integration_configs').insertOne({
      _id: id,
      orgId: ORG_ID,
      direction: 'SCHEDULED',
      name: 'Daily summary export',
      type: 'EXPORT',
      isActive: true,
      dataSource: {
        type: 'SQL',
        query: 'SELECT id, total FROM orders WHERE status = "OPEN"',
        connection: { host: 'db.example.test', port: 5432, database: 'orders', username: 'reader', password: 'db-password-1' },
      },
      transformation: { mode: 'SCRIPT', script: 'return { rows: payload };' },
      destination: { type: 'HTTP_API', targetUrl: 'https://partner.example.test/export', method: 'POST' },
      targetUrl: 'https://partner.example.test/export',
      schedule: { type: 'CRON', expression: '0 9 * * *', timezone: 'Asia/Kolkata' },
      liveRevision: 1,
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    await revisions.ensureBaselineRevision(ORG_ID, id);

    await draftService.saveDraft(ORG_ID, String(id), {
      changes: { schedule: { type: 'CRON', expression: 'not-a-cron', timezone: 'UTC' } },
    });
    const badSim = await draftService.simulateDraft(ORG_ID, String(id));
    expect(badSim.passed).toBe(false);

    const goodSave = await draftService.saveDraft(ORG_ID, String(id), {
      changes: { schedule: { type: 'CRON', expression: '30 6 * * *', timezone: 'America/New_York' } },
    });
    const goodSim = await draftService.simulateDraft(ORG_ID, String(id));
    expect(goodSim.passed).toBe(true);
    expect(goodSim.declaration.kind).toBe('simulation');
    expect(goodSim.declaration.networkEffects).toBe('none');
    expect(Array.isArray(goodSim.nextRuns)).toBe(true);
    expect(goodSim.nextRuns).toHaveLength(3);

    const liveBefore = await getCollection('integration_configs').findOne({ _id: id, orgId: ORG_ID });
    expect(liveBefore.schedule.expression).toBe('0 9 * * *');

    const pub = await draftService.publishDraft(ORG_ID, String(id), {
      expectedRevision: 1,
      expectedDraftVersion: goodSave.draft.version,
    });
    expect(pub.published).toBe(true);
    expect(mockScheduler.scheduleJob).toHaveBeenCalledTimes(1);

    const liveAfter = await getCollection('integration_configs').findOne({ _id: id, orgId: ORG_ID });
    expect(liveAfter.schedule).toEqual({ type: 'CRON', expression: '30 6 * * *', timezone: 'America/New_York' });
    expect(liveAfter.dataSource.query).toBe('SELECT id, total FROM orders WHERE status = "OPEN"');
    expect(liveAfter.dataSource.connection.password).toBe('db-password-1');
    expect(liveAfter.destination.type).toBe('HTTP_API');
  });

  test('script job draft handles env vars as Unset / Stored / Replaced / Removed without touching live secrets', async () => {
    const id = new ObjectId();
    const liveSecretKey = `script-job:${id}:EXISTING_TOKEN`;
    await gatewaySecrets.setSecret(liveSecretKey, 'live-secret-value', ORG_ID);

    await getCollection('integration_configs').insertOne({
      _id: id,
      orgId: ORG_ID,
      direction: 'SCRIPT_JOB',
      name: 'Nightly sync script',
      type: 'SCRIPT_JOB',
      runtime: 'NODE_PROCESS',
      script: 'module.exports = async () => ({ ok: true });',
      dependencies: [{ name: 'lodash', version: '4.17.21' }],
      depsStatus: 'installed',
      environmentVariables: [
        { key: 'EXISTING_TOKEN', secretKey: liveSecretKey, hasValue: true, createdAt: new Date(), updatedAt: new Date() },
      ],
      schedule: { type: 'INTERVAL', intervalMs: 3600000 },
      isActive: true,
      liveRevision: 1,
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    await revisions.ensureBaselineRevision(ORG_ID, id);

    const saved = await draftService.saveDraft(ORG_ID, String(id), {
      changes: { script: 'module.exports = async () => ({ ok: true, v: 2 });' },
      envVarChanges: [
        { key: 'EXISTING_TOKEN', action: 'replace', value: 'draft-secret-value' },
        { key: 'NEW_API_KEY', action: 'replace', value: 'new-api-secret' },
      ],
    });
    expect(saved.conflict).toBe(false);
    expect(JSON.stringify(saved.draft)).not.toContain('draft-secret-value');
    expect(JSON.stringify(saved.draft)).not.toContain('new-api-secret');
    expect(JSON.stringify(saved.draft)).not.toContain('********');
    expect(saved.draft.envVarStates).toEqual(
      expect.arrayContaining([
        { key: 'EXISTING_TOKEN', state: 'replaced' },
        { key: 'NEW_API_KEY', state: 'replaced' },
      ])
    );

    expect(await gatewaySecrets.getSecret(liveSecretKey, ORG_ID)).toBe('live-secret-value');

    const sim = await draftService.simulateDraft(ORG_ID, String(id));
    expect(sim.passed).toBe(true);
    const pub = await draftService.publishDraft(ORG_ID, String(id), {
      expectedRevision: 1,
      expectedDraftVersion: saved.draft.version,
    });
    expect(pub.published).toBe(true);

    expect(await gatewaySecrets.getSecret(liveSecretKey, ORG_ID)).toBe('draft-secret-value');
    expect(await gatewaySecrets.getSecret(`script-job:${id}:NEW_API_KEY`, ORG_ID)).toBe('new-api-secret');
    expect(await gatewaySecrets.getSecret(`script-job-draft:${id}:EXISTING_TOKEN`, ORG_ID)).toBeNull();
    expect(await gatewaySecrets.getSecret(`script-job-draft:${id}:NEW_API_KEY`, ORG_ID)).toBeNull();

    const draft2 = await draftService.saveDraft(ORG_ID, String(id), {
      envVarChanges: [{ key: 'EXISTING_TOKEN', action: 'replace', value: 'discarded-value' }],
    });
    expect(draft2.conflict).toBe(false);
    await draftService.discardDraft(ORG_ID, String(id));
    expect(await gatewaySecrets.getSecret(`script-job-draft:${id}:EXISTING_TOKEN`, ORG_ID)).toBeNull();
    expect(await gatewaySecrets.getSecret(liveSecretKey, ORG_ID)).toBe('draft-secret-value');
  });

  test('parallel destinations keep permanent destination ids after reorder in draft and publish', async () => {
    const id = new ObjectId();
    const idA = 'act_Alpha1111111';
    const idB = 'act_Beta22222222';
    await getCollection('integration_configs').insertOne({
      _id: id,
      orgId: ORG_ID,
      direction: 'OUTBOUND',
      name: 'Order fan-out',
      type: 'ORDER_CREATED',
      eventType: 'ORDER_CREATED',
      isActive: true,
      actions: [
        { id: idA, name: 'Warehouse', kind: 'HTTP', targetUrl: 'https://warehouse.example.test/hook', httpMethod: 'POST' },
        { id: idB, name: 'Billing', kind: 'HTTP', targetUrl: 'https://billing.example.test/hook', httpMethod: 'POST' },
      ],
      liveRevision: 1,
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    await revisions.ensureBaselineRevision(ORG_ID, id);

    const saved = await draftService.saveDraft(ORG_ID, String(id), {
      changes: {
        actions: [
          { id: idB, name: 'Billing', kind: 'HTTP', targetUrl: 'https://billing.example.test/hook', httpMethod: 'POST' },
          { id: idA, name: 'Warehouse', kind: 'HTTP', targetUrl: 'https://warehouse.example.test/hook', httpMethod: 'POST' },
        ],
      },
    });
    expect(saved.conflict).toBe(false);

    const sim = await draftService.simulateDraft(ORG_ID, String(id), { sample: { orderId: 'O-1' } });
    expect(sim.passed).toBe(true);

    const pub = await draftService.publishDraft(ORG_ID, String(id), {
      expectedRevision: 1,
      expectedDraftVersion: saved.draft.version,
    });
    expect(pub.published).toBe(true);

    const liveAfter = await getCollection('integration_configs').findOne({ _id: id, orgId: ORG_ID });
    expect(liveAfter.actions.map((a) => ({ id: a.id, name: a.name }))).toEqual([
      { id: idB, name: 'Billing' },
      { id: idA, name: 'Warehouse' },
    ]);
  });

  test('draft helper exposes draft envVarStates with metadata only', () => {
    const masked = drafts.maskDraftForResponse(
      {
        _id: new ObjectId(),
        integrationId: new ObjectId(),
        baseRevision: 1,
        version: 1,
        patch: {},
        clearedPaths: [],
        clearedSecrets: [],
        draftEnvVars: [{ key: 'API_KEY', state: 'replaced' }],
      },
      {
        direction: 'SCRIPT_JOB',
        environmentVariables: [{ key: 'STORED_KEY', secretKey: 'k', hasValue: true }],
      },
      { liveRevision: 1, fingerprint: 'sha256:abc', classification: { changedFields: [], changeKind: 'behaviour', requiresSimulation: true } }
    );
    expect(masked.envVarStates).toEqual(
      expect.arrayContaining([
        { key: 'STORED_KEY', state: 'stored' },
        { key: 'API_KEY', state: 'replaced' },
      ])
    );
  });
});
