'use strict';

const { ObjectId } = require('mongodb');

function matchFilter(doc, filter) {
  return Object.entries(filter || {}).every(([key, cond]) => {
    if (key === '$or') return cond.some((sub) => matchFilter(doc, sub));
    const value = doc[key];
    if (cond && typeof cond === 'object' && !(cond instanceof ObjectId) && !(cond instanceof Date)) {
      if ('$lte' in cond) return value <= cond.$lte;
      if ('$in' in cond) return cond.$in.some((item) => String(item) === String(value));
      if ('$ne' in cond) return String(value) !== String(cond.$ne);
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
          rows = [...rows].sort((a, b) => (a[key] - b[key]) * dir);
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
    async updateOne(filter, update) {
      const idx = docs.findIndex((d) => matchFilter(d, filter));
      if (idx === -1) return { matchedCount: 0, modifiedCount: 0 };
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
      let deletedCount = 0;
      for (let i = docs.length - 1; i >= 0; i -= 1) {
        if (matchFilter(docs[i], filter)) {
          docs.splice(i, 1);
          deletedCount += 1;
        }
      }
      return { deletedCount };
    },
  };
}

const collections = {};
const mockDb = {
  collection: (name) => {
    collections[name] = collections[name] || makeCollection(name);
    return collections[name];
  },
};

jest.mock('../../src/mongodb', () => ({
  ObjectId: require('mongodb').ObjectId,
  getDbSafe: jest.fn(async () => mockDb),
  toObjectId: (id) => {
    const { ObjectId: MockObjectId } = require('mongodb');
    if (id instanceof MockObjectId) return id;
    return MockObjectId.isValid(String(id)) ? new MockObjectId(String(id)) : null;
  },
}));

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/utils/url-check', () => ({
  validateTargetUrl: jest.fn(async (url) => {
    if (!url || !/^https?:\/\//.test(url) || url.includes('blocked.invalid')) {
      return { valid: false, reason: 'Target URL is not allowed' };
    }
    return { valid: true };
  }),
}));
jest.mock('../../src/services/destination-http-client', () => ({
  getOrgDestinationPolicy: jest.fn(async () => ({ allowHosts: [] })),
}));

const revisions = require('../../src/data/integration-revisions');
const drafts = require('../../src/data/integration-drafts');
const draftService = require('../../src/services/integration-draft-service');
const { runWithRequest } = require('../../src/utils/request-context');
const { SECRET_MASK } = require('../../src/utils/integration-secrets');

const ORG_ID = 7;

async function seedIntegration(overrides = {}) {
  const id = new ObjectId();
  const now = new Date('2026-12-01T10:00:00Z');
  const doc = {
    _id: id,
    orgId: ORG_ID,
    orgUnitRid: ORG_ID,
    name: 'Orders webhook',
    description: 'Sends order events',
    type: 'ORDER_CREATED',
    eventType: 'ORDER_CREATED',
    direction: 'OUTBOUND',
    scope: 'INCLUDE_CHILDREN',
    excludedOrgUnits: [],
    targetUrl: 'https://partner-a.example.test/orders',
    httpMethod: 'POST',
    outgoingAuthType: 'API_KEY',
    outgoingAuthConfig: { headerName: 'X-Api-Key', apiKey: 'live-secret-123' },
    primaryActionId: 'act_aaaaaaaaaaaa',
    isActive: true,
    timeoutMs: 5000,
    retryCount: 3,
    transformationMode: 'NONE',
    transformation: { mode: 'NONE', script: '' },
    stages: [],
    liveRevision: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  await mockDb.collection('integration_configs').insertOne(doc);
  await revisions.recordRevision({ integrationId: id, source: 'CREATED' });
  return doc;
}

beforeEach(() => {
  for (const key of Object.keys(collections)) delete collections[key];
});

describe('issue #32: server-owned drafts, fingerprints, checks, CAS publish and secrets', () => {
  it('saves only changed fields to a server draft without altering the live integration', async () => {
    const live = await seedIntegration();
    const result = await runWithRequest({ user: { id: 'u-avery', email: 'avery@clinic.example.test' } }, () =>
      drafts.saveDraft(ORG_ID, String(live._id), {
        changes: {
          name: 'Orders webhook', // unchanged -> must not be stored in patch
          targetUrl: 'https://partner-b.example.test/orders',
        },
        expectedDraftVersion: 0,
      })
    );

    expect(result.conflict).toBe(false);
    expect(result.draft.baseRevision).toBe(1);
    expect(result.draft.version).toBe(1);
    expect(result.draft.author).toEqual({ id: 'u-avery', email: 'avery@clinic.example.test' });
    expect(result.draft.changedFields).toEqual(['targetUrl']);
    expect(result.draft.patch).toEqual({ targetUrl: 'https://partner-b.example.test/orders' });

    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.targetUrl).toBe('https://partner-a.example.test/orders');
  });

  it('never round-trips masked secrets and supports explicit replace and clear', async () => {
    const live = await seedIntegration();

    await expect(
      drafts.saveDraft(ORG_ID, String(live._id), {
        changes: { outgoingAuthConfig: { headerName: 'X-Api-Key', apiKey: SECRET_MASK } },
        expectedDraftVersion: 0,
      })
    ).rejects.toMatchObject({ code: 'MASKED_VALUE_NOT_ALLOWED' });

    const replaced = await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { outgoingAuthConfig: { apiKey: 'draft-secret-456' } },
      expectedDraftVersion: 0,
    });
    expect(replaced.draft.patch.outgoingAuthConfig.apiKey).toBe(SECRET_MASK);
    expect(replaced.draft.replacedSecrets).toContain('outgoingAuthConfig.apiKey');
    expect(JSON.stringify(replaced)).not.toContain('draft-secret-456');

    const cleared = await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { outgoingAuthType: 'NONE' },
      clearedSecrets: ['outgoingAuthConfig.apiKey'],
      expectedDraftVersion: 1,
    });
    expect(cleared.draft.clearedSecrets).toContain('outgoingAuthConfig.apiKey');

    const sim = await draftService.simulateDraft(ORG_ID, String(live._id), {
      sample: { orderId: 'ord-1' },
      actor: { id: 'u-avery', email: 'avery@clinic.example.test' },
    });
    expect(sim.passed).toBe(true);

    const published = await draftService.publishDraft(ORG_ID, String(live._id), {
      expectedRevision: 1,
      expectedDraftVersion: 2,
      user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
    });
    expect(published.published).toBe(true);
    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.outgoingAuthType).toBe('NONE');
    expect(liveAfter.outgoingAuthConfig?.apiKey).toBeUndefined();
  });

  it('invalidates a passing simulation when a behavioural field or dependency version changes (fingerprint invalidation)', async () => {
    const credentials = require('../../src/data/credentials');
    const createdCred = await credentials.createCredentialPlaceholder(ORG_ID, {
      provider: 'PartnerA',
      name: 'Partner A token',
      environment: 'production',
      fields: [{ key: 'token', label: 'Token', required: true }],
    });
    await credentials.setCredentialValues(ORG_ID, createdCred.id, { token: 'initial-cred-token' });

    const live = await seedIntegration({
      stages: [
        {
          id: 'check-1',
          name: 'Check delivery',
          hook: 'after_response',
          enabled: true,
          effect: 'observe',
          runner: { type: 'http', config: { method: 'GET', url: 'https://status.example.test/check' } },
          auth: {
            credentialRef: createdCred.id,
            headers: { Authorization: 'Bearer {{ credential.token }}' },
            allowedOrigins: ['https://status.example.test'],
          },
        },
      ],
    });

    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { targetUrl: 'https://partner-v2.example.test/orders' },
      expectedDraftVersion: 0,
    });

    const sim = await draftService.simulateDraft(ORG_ID, String(live._id), {
      sample: { orderId: 'ord-1' },
      actor: { id: 'u-avery', email: 'avery@clinic.example.test' },
    });
    expect(sim.passed).toBe(true);
    expect(sim.declaration.kind).toBe('simulation');
    expect(sim.declaration.networkEffects).toBe('none');

    let state = await draftService.getDraftState(ORG_ID, String(live._id), { user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' } });
    expect(state.draft.checkStatus).toBe('passed');
    const fp1 = state.draft.fingerprint;

    // Relevant edit: changing retryCount changes the fingerprint and invalidates the test
    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { retryCount: 5 },
      expectedDraftVersion: 1,
    });
    state = await draftService.getDraftState(ORG_ID, String(live._id), { user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' } });
    expect(state.draft.fingerprint).not.toBe(fp1);
    expect(state.draft.checkStatus).toBe('stale');

    await expect(
      draftService.publishDraft(ORG_ID, String(live._id), {
        expectedRevision: 1,
        expectedDraftVersion: 2,
        user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
      })
    ).rejects.toMatchObject({ code: 'SIMULATION_STALE' });

    // Re-simulate for fp2
    const sim2 = await draftService.simulateDraft(ORG_ID, String(live._id), {
      sample: { orderId: 'ord-1' },
      actor: { id: 'u-avery', email: 'avery@clinic.example.test' },
    });
    expect(sim2.passed).toBe(true);
    const fp2 = sim2.fingerprint;

    // Dependency version change: credential placeholder rotated -> invalidates simulation
    await mockDb.collection('credential_placeholders').updateOne(
      { placeholderId: createdCred.id },
      { $set: { updatedAt: new Date(Date.now() + 5000) } }
    );
    state = await draftService.getDraftState(ORG_ID, String(live._id), { user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' } });
    expect(state.draft.fingerprint).not.toBe(fp2);
    expect(state.draft.checkStatus).toBe('stale');
  });

  it('allows label-only publish without a simulation test, while still running validation', async () => {
    const live = await seedIntegration();

    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { name: 'Orders webhook (renamed)', description: 'Updated label only' },
      expectedDraftVersion: 0,
    });

    const state = await draftService.getDraftState(ORG_ID, String(live._id), {
      user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
    });
    expect(state.draft.changeKind).toBe('label_only');
    expect(state.draft.requiresSimulation).toBe(false);

    const published = await draftService.publishDraft(ORG_ID, String(live._id), {
      expectedRevision: 1,
      expectedDraftVersion: 1,
      user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
    });
    expect(published.published).toBe(true);
    expect(published.revision).toBe(2);

    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.name).toBe('Orders webhook (renamed)');
  });

  it('blocks publish when validation or simulation fails (failing-check block) and leaves live untouched', async () => {
    const live = await seedIntegration();

    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: {
        transformationMode: 'SCRIPT',
        transformation: { mode: 'SCRIPT', script: 'throw new Error("boom");' },
      },
      expectedDraftVersion: 0,
    });

    const sim = await draftService.simulateDraft(ORG_ID, String(live._id), {
      sample: { orderId: 'ord-1' },
      actor: { id: 'u-avery', email: 'avery@clinic.example.test' },
    });
    expect(sim.passed).toBe(false);
    expect(sim.status).toBe('failed');

    await expect(
      draftService.publishDraft(ORG_ID, String(live._id), {
        expectedRevision: 1,
        expectedDraftVersion: 1,
        user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
      })
    ).rejects.toMatchObject({ code: 'CHECK_FAILED' });

    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.transformationMode).toBe('NONE');
    expect(liveAfter.liveRevision).toBe(1);
  });

  it('prevents two editors from overwriting each other (draft conflict and CAS publish conflict with three-way diff)', async () => {
    const live = await seedIntegration();

    // Editor A creates draft
    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { targetUrl: 'https://editor-a.example.test/orders' },
      expectedDraftVersion: 0,
      expectedBaseRevision: 1,
    });

    // Editor B loaded when no draft existed (expectedDraftVersion: 0) -> rejected with 409 DRAFT_CONFLICT
    const bSave = await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { targetUrl: 'https://editor-b.example.test/orders' },
      expectedDraftVersion: 0,
      expectedBaseRevision: 1,
    });
    expect(bSave.conflict).toBe(true);
    expect(bSave.code).toBe('DRAFT_CONFLICT');

    // Simulate Editor A's draft so it is ready to publish
    await draftService.simulateDraft(ORG_ID, String(live._id), {
      sample: {},
      actor: { id: 'u-avery', email: 'avery@clinic.example.test' },
    });

    // Meanwhile, live advances to v2 (e.g. another editor published/restored)
    const liveUpdatedAt = new Date('2026-12-01T11:00:00Z');
    await mockDb.collection('integration_configs').updateOne(
      { _id: live._id },
      { $set: { targetUrl: 'https://editor-b.example.test/live', liveRevision: 2, updatedAt: liveUpdatedAt } }
    );
    await revisions.recordRevision({ integrationId: live._id, source: 'UPDATED' });

    // Editor A tries to publish with expectedRevision: 1 -> 409 PUBLISH_CONFLICT + three-way comparison
    const publishRes = await draftService.publishDraft(ORG_ID, String(live._id), {
      expectedRevision: 1,
      expectedDraftVersion: 1,
      user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
    });
    expect(publishRes.conflict).toBe(true);
    expect(publishRes.code).toBe('PUBLISH_CONFLICT');
    expect(publishRes.threeWay).toMatchObject({
      baseRevision: 1,
      liveRevision: 2,
      hasConflicts: true,
    });
    expect(publishRes.threeWay.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'targetUrl',
          base: 'https://partner-a.example.test/orders',
          live: 'https://editor-b.example.test/live',
          draft: 'https://editor-a.example.test/orders',
          conflict: true,
        }),
      ])
    );

    // Live v2 remains untouched
    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.targetUrl).toBe('https://editor-b.example.test/live');
    expect(liveAfter.liveRevision).toBe(2);

    // Editor A reloads/rebases keeping non-sensitive edits
    const rebased = await draftService.rebaseDraft(ORG_ID, String(live._id), {
      expectedDraftVersion: 1,
      actor: { id: 'u-avery', email: 'avery@clinic.example.test' },
    });
    expect(rebased.draft.baseRevision).toBe(2);
    expect(rebased.draft.patch.targetUrl).toBe('https://editor-a.example.test/orders');
    expect(rebased.draft.checkStatus).toBe('untested');
  });

  it('keeps the previous live revision untouched when publish fails mid-save', async () => {
    const live = await seedIntegration();
    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { targetUrl: 'https://blocked.invalid/internal' },
      expectedDraftVersion: 0,
    });

    // Cannot publish invalid URL -> live untouched
    await expect(
      draftService.publishDraft(ORG_ID, String(live._id), {
        expectedRevision: 1,
        expectedDraftVersion: 1,
        user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.targetUrl).toBe('https://partner-a.example.test/orders');
    expect(liveAfter.liveRevision).toBe(1);
    expect(await revisions.listRevisions(ORG_ID, live._id)).toHaveLength(1);
  });

  it('rolls back live config when recording the revision throws mid-publish', async () => {
    const live = await seedIntegration();
    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: { name: 'Orders webhook (renamed)' },
      expectedDraftVersion: 0,
    });

    const revsCol = mockDb.collection('integration_revisions');
    const spy = jest.spyOn(revsCol, 'insertOne').mockRejectedValueOnce(new Error('revision store offline'));
    await expect(
      draftService.publishDraft(ORG_ID, String(live._id), {
        expectedRevision: 1,
        expectedDraftVersion: 1,
        user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
      })
    ).rejects.toThrow('revision store offline');
    spy.mockRestore();

    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.name).toBe('Orders webhook');
    expect(liveAfter.liveRevision).toBe(1);
    expect(await revisions.listRevisions(ORG_ID, live._id)).toHaveLength(1);
    // Draft is preserved so the editor can retry once the store recovers.
    expect(await drafts.getDraft(ORG_ID, String(live._id))).not.toBeNull();
  });

  it('rolls back live config when recording the revision throws mid-restore and enforces atomic CAS on expectedRevision', async () => {
    const live = await seedIntegration();
    const v2UpdatedAt = new Date('2026-12-01T11:00:00Z');
    await mockDb.collection('integration_configs').updateOne(
      { _id: live._id },
      { $set: { targetUrl: 'https://partner-v2.example.test/orders', updatedAt: v2UpdatedAt, liveRevision: 2 } }
    );
    await revisions.recordRevision({ integrationId: live._id, source: 'UPDATED', previous: live });

    const revsCol = mockDb.collection('integration_revisions');
    const spy = jest.spyOn(revsCol, 'insertOne').mockRejectedValueOnce(new Error('revision store offline'));
    await expect(
      revisions.restoreRevision(ORG_ID, live._id, 1, { expectedRevision: 2 })
    ).rejects.toThrow('revision store offline');
    spy.mockRestore();

    const liveAfterRollback = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfterRollback.targetUrl).toBe('https://partner-v2.example.test/orders');
    expect(liveAfterRollback.liveRevision).toBe(2);

    // Simulate a concurrent write between reading `before` and executing `updateOne`.
    const configsCol = mockDb.collection('integration_configs');
    const origUpdateOne = configsCol.updateOne.bind(configsCol);
    const raceSpy = jest.spyOn(configsCol, 'updateOne').mockImplementationOnce(async (filter, update) => {
      await origUpdateOne(
        { _id: live._id },
        { $set: { targetUrl: 'https://partner-concurrent.example.test/orders', updatedAt: new Date('2026-12-01T12:00:00Z') } }
      );
      return origUpdateOne(filter, update);
    });
    const conflictRes = await revisions.restoreRevision(ORG_ID, live._id, 1, { expectedRevision: 2 });
    raceSpy.mockRestore();

    expect(conflictRes).toMatchObject({ conflict: true });
    const liveAfterRace = await configsCol.findOne({ _id: live._id });
    expect(liveAfterRace.targetUrl).toBe('https://partner-concurrent.example.test/orders');
  });

  it('preserves permanent destination ids across draft saves and reconciles on publish', async () => {
    const live = await seedIntegration({
      targetUrl: 'https://placeholder.example.test',
      primaryActionId: undefined,
      actions: [
        { id: 'act_111111111111', name: 'Partner One', targetUrl: 'https://one.example.test/hook', httpMethod: 'POST', transformationMode: 'NONE' },
        { id: 'act_222222222222', name: 'Partner Two', targetUrl: 'https://two.example.test/hook', httpMethod: 'POST', transformationMode: 'NONE' },
      ],
    });

    await drafts.saveDraft(ORG_ID, String(live._id), {
      changes: {
        actions: [
          { id: 'act_222222222222', name: 'Partner Two', targetUrl: 'https://two.example.test/v2', httpMethod: 'POST', transformationMode: 'NONE' },
          { id: 'act_111111111111', name: 'Partner One', targetUrl: 'https://one.example.test/hook', httpMethod: 'POST', transformationMode: 'NONE' },
          { name: 'Partner Three', targetUrl: 'https://three.example.test/hook', httpMethod: 'POST', transformationMode: 'NONE' },
        ],
      },
      expectedDraftVersion: 0,
    });

    const review = await draftService.reviewDraft(ORG_ID, String(live._id), {
      user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
    });
    expect(review.destinationChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'act_222222222222', kind: 'modified' }),
        expect.objectContaining({ kind: 'added', name: 'Partner Three' }),
      ])
    );

    await draftService.simulateDraft(ORG_ID, String(live._id), {
      sample: {},
      actor: { id: 'u-avery', email: 'avery@clinic.example.test' },
    });

    const published = await draftService.publishDraft(ORG_ID, String(live._id), {
      expectedRevision: 1,
      expectedDraftVersion: 1,
      user: { id: 'u-avery', role: 'INTEGRATION_EDITOR' },
    });
    expect(published.published).toBe(true);
    const liveAfter = await mockDb.collection('integration_configs').findOne({ _id: live._id });
    expect(liveAfter.actions[0].id).toBe('act_222222222222');
    expect(liveAfter.actions[1].id).toBe('act_111111111111');
    expect(liveAfter.actions[2].id).toMatch(/^act_[A-Za-z0-9_-]{12}$/);
  });
});
