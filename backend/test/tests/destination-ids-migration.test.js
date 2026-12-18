'use strict';

const { assignActionIds } = require('../../src/scripts/assign-action-ids');
const { isActionId } = require('../../src/utils/action-ids');

// A tiny in-memory db: find(), updateOne({_id}, {$set}).
function fakeDb(collections) {
  const store = JSON.parse(JSON.stringify(collections));
  return {
    store,
    collection(name) {
      const docs = (store[name] = store[name] || []);
      return {
        find: () => ({ toArray: async () => docs.map((d) => JSON.parse(JSON.stringify(d))) }),
        updateOne: async (filter, update) => {
          const doc = docs.find((d) => d._id === filter._id);
          for (const [path, value] of Object.entries(update.$set)) {
            const keys = path.split('.');
            const last = keys.pop();
            keys.reduce((node, key) => node[key], doc)[last] = value;
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
      };
    },
  };
}

const seed = () => ({
  integration_configs: [
    { _id: 'i1', orgId: 1, name: 'Two destinations', actions: [{ name: 'Alpha', targetUrl: 'https://a.example.test' }, { name: 'Beta', targetUrl: 'https://b.example.test' }] },
    { _id: 'i2', orgId: 1, name: 'Single', targetUrl: 'https://single.example.test' },
    { _id: 'i3', orgId: 1, name: 'Already done', actions: [{ id: 'act_keepkeepkeep', name: 'Gamma' }], primaryActionId: undefined },
  ],
  integration_revisions: [
    { _id: 'r1', integrationId: 'i1', revision: 1, snapshot: { actions: [{ name: 'Beta' }, { name: 'Alpha' }, { name: 'Removed later' }] } },
    { _id: 'r2', integrationId: 'i2', revision: 1, snapshot: { targetUrl: 'https://single.example.test' } },
  ],
});

describe('assign-action-ids migration', () => {
  it('gives every action and every single-destination integration an id', async () => {
    const db = fakeDb(seed());
    const report = await assignActionIds(db, { log: () => {} });
    const [i1, i2, i3] = db.store.integration_configs;
    expect(i1.actions.every((a) => isActionId(a.id))).toBe(true);
    expect(isActionId(i2.primaryActionId)).toBe(true);
    expect(i3.actions[0].id).toBe('act_keepkeepkeep');
    expect(report.integrationsChanged).toBe(2);
  });

  it('gives old revisions ids, matching the same destination (by name) to its current id', async () => {
    const db = fakeDb(seed());
    await assignActionIds(db, { log: () => {} });
    const [i1] = db.store.integration_configs;
    const snapshot = db.store.integration_revisions[0].snapshot.actions;
    expect(snapshot.every((a) => isActionId(a.id))).toBe(true);
    expect(snapshot[0].id).toBe(i1.actions[1].id); // Beta
    expect(snapshot[1].id).toBe(i1.actions[0].id); // Alpha
    expect(i1.actions.map((a) => a.id)).not.toContain(snapshot[2].id); // a removed destination gets its own id
    expect(db.store.integration_revisions[1].snapshot.primaryActionId).toBe(db.store.integration_configs[1].primaryActionId);
  });

  it('changes nothing on a second run', async () => {
    const db = fakeDb(seed());
    await assignActionIds(db, { log: () => {} });
    const after = JSON.stringify(db.store);
    const second = await assignActionIds(db, { log: () => {} });
    expect(JSON.stringify(db.store)).toBe(after);
    expect(second).toMatchObject({ integrationsChanged: 0, revisionsChanged: 0 });
  });

  it('dry run reports but writes nothing', async () => {
    const db = fakeDb(seed());
    const before = JSON.stringify(db.store);
    const report = await assignActionIds(db, { dryRun: true, log: () => {} });
    expect(JSON.stringify(db.store)).toBe(before);
    expect(report.integrationsChanged).toBe(2);
  });

  it('logs what it did', async () => {
    const lines = [];
    await assignActionIds(fakeDb(seed()), { log: (...args) => lines.push(args.join(' ')) });
    expect(lines.join('\n')).toMatch(/2 integrations/);
  });
});
