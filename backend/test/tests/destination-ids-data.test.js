'use strict';

// Issue #15: the save paths (create, update, bulk edit, duplicate, revision save) keep and assign destination ids.
const mockDocs = [];
const mockRevisions = [];
const { ObjectId } = require('mongodb');

const mockMatch = (doc, filter) => Object.entries(filter || {}).every(([key, cond]) => {
  if (key === '$or') return cond.some((f) => mockMatch(doc, f));
  if (cond && typeof cond === 'object' && '$in' in cond) return cond.$in.some((v) => String(v) === String(doc[key]));
  if (cond && typeof cond === 'object' && !(cond instanceof ObjectId) && !(cond instanceof Date)) return true;
  return String(doc[key]) === String(cond);
});
const mockCollection = (docs) => ({
  insertOne: async (doc) => { const stored = { _id: new ObjectId(), ...doc }; docs.push(stored); return { insertedId: stored._id }; },
  findOne: async (filter) => docs.find((d) => mockMatch(d, filter)) || null,
  find: (filter) => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }), toArray: async () => docs.filter((d) => mockMatch(d, filter)).map((d) => ({ ...d })) }),
  updateOne: async (filter, update) => {
    const doc = docs.find((d) => mockMatch(d, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    Object.assign(doc, update.$set || {});
    return { matchedCount: 1, modifiedCount: 1 };
  },
  updateMany: async (filter, update) => { const hit = docs.filter((d) => mockMatch(d, filter)); hit.forEach((d) => Object.assign(d, update.$set)); return { modifiedCount: hit.length }; },
});

jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: (name) => mockCollection(name === 'integration_revisions' ? mockRevisions : mockDocs) })),
  toObjectId: (v) => new (require('mongodb').ObjectId)(String(v)),
  ObjectId: require('mongodb').ObjectId,
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/data/integration-revisions', () => ({ captureRevision: jest.fn(async () => null) }));
jest.mock('../../src/data/store', () => ({ getTenant: jest.fn(), findTenantByChildRid: jest.fn() }));
jest.mock('../../src/db', () => ({ isConfigured: () => false }));

const integrations = require('../../src/data/integrations');
const { isActionId } = require('../../src/utils/action-ids');

const payload = (extra = {}) => ({
  name: 'Partner feed', eventType: 'ORDER_CREATED', direction: 'OUTBOUND', scope: 'ENTITY_ONLY', httpMethod: 'POST',
  outgoingAuthType: 'NONE', timeoutMs: 5000, retryCount: 2, isActive: true, ...extra,
});
const idsOf = (integration) => integration.actions.map((a) => a.id);

describe('destination ids in the save paths', () => {
  beforeEach(() => { mockDocs.length = 0; mockRevisions.length = 0; });

  it('create gives every destination an id, and a single send a primaryActionId', async () => {
    const multi = await integrations.addIntegration(1, payload({ actions: [{ name: 'A', targetUrl: 'https://a.example.test' }, { name: 'B', targetUrl: 'https://b.example.test' }] }));
    expect(idsOf(multi).every(isActionId)).toBe(true);
    const single = await integrations.addIntegration(1, payload({ targetUrl: 'https://single.example.test' }));
    expect(isActionId(single.primaryActionId)).toBe(true);
    expect(single.primaryActionId).toBe(mockDocs[1].primaryActionId);
  });

  it('duplicate (create from a saved integration) gets fresh ids', async () => {
    const original = await integrations.addIntegration(1, payload({ actions: [{ name: 'A', targetUrl: 'https://a.example.test' }] }));
    const { id, ...copyData } = original;
    const copy = await integrations.addIntegration(1, { ...copyData, name: 'Partner feed (Copy)' });
    expect(copy.actions[0].id).not.toBe(original.actions[0].id);
    expect(isActionId(copy.actions[0].id)).toBe(true);
  });

  it('update keeps ids through reorder, rename and edit; a new destination gets a new id; delete removes only its own', async () => {
    const created = await integrations.addIntegration(1, payload({ actions: [{ name: 'A', targetUrl: 'https://a.example.test' }, { name: 'B', targetUrl: 'https://b.example.test' }] }));
    const [a, b] = created.actions;

    const reordered = await integrations.updateIntegration(1, created.id, { actions: [{ ...b }, { ...a }] });
    expect(idsOf(reordered)).toEqual([b.id, a.id]);

    const renamed = await integrations.updateIntegration(1, created.id, { actions: [{ ...b, name: 'B renamed' }, { ...a, targetUrl: 'https://a2.example.test' }] });
    expect(idsOf(renamed)).toEqual([b.id, a.id]);

    const added = await integrations.updateIntegration(1, created.id, { actions: [...renamed.actions, { name: 'C', targetUrl: 'https://c.example.test' }] });
    expect(idsOf(added).slice(0, 2)).toEqual([b.id, a.id]);
    expect(isActionId(added.actions[2].id)).toBe(true);

    const deleted = await integrations.updateIntegration(1, created.id, { actions: added.actions.filter((x) => x.id !== b.id) });
    expect(idsOf(deleted)).toEqual([a.id, added.actions[2].id]);
  });

  it('an integration saved before ids existed gets them on its next save', async () => {
    mockDocs.push({ _id: new ObjectId(), orgId: 1, name: 'Old', direction: 'OUTBOUND', actions: [{ name: 'Old A' }], isActive: true });
    const id = String(mockDocs[0]._id);
    const saved = await integrations.updateIntegration(1, id, { name: 'Old, renamed', actions: [{ name: 'Old A' }] });
    expect(isActionId(saved.actions[0].id)).toBe(true);
    const again = await integrations.updateIntegration(1, id, { actions: saved.actions });
    expect(again.actions[0].id).toBe(saved.actions[0].id);
  });

  it('a single send keeps its primaryActionId through updates', async () => {
    const created = await integrations.addIntegration(1, payload({ targetUrl: 'https://single.example.test' }));
    const updated = await integrations.updateIntegration(1, created.id, { name: 'Renamed', targetUrl: 'https://other.example.test' });
    expect(isActionId(created.primaryActionId)).toBe(true);
    expect(updated.primaryActionId).toBe(created.primaryActionId);
  });

  it('bulk edit keeps each integration\'s own ids', async () => {
    const one = await integrations.addIntegration(1, payload({ name: 'One', actions: [{ name: 'A', targetUrl: 'https://a.example.test' }] }));
    const two = await integrations.addIntegration(1, payload({ name: 'Two', actions: [{ name: 'A', targetUrl: 'https://a.example.test' }] }));
    await integrations.bulkUpdateIntegrations(1, [one.id, two.id], { actions: [{ ...one.actions[0], name: 'A edited' }] });
    expect(mockDocs[0].actions[0].id).toBe(one.actions[0].id);
    expect(isActionId(mockDocs[1].actions[0].id)).toBe(true);
    expect(mockDocs[1].actions[0].id).not.toBe(one.actions[0].id); // two never owned one's id
    expect(mockDocs[1].actions[0].name).toBe('A edited');
  });
});
