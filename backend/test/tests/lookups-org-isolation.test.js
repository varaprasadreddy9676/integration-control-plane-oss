'use strict';

const rows = [];
const mockLookups = {
  findOne: jest.fn(async () => null),
  insertOne: jest.fn(async (row) => rows.push(row)),
  updateOne: jest.fn(async () => ({})),
};
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: () => mockLookups })),
  toObjectId: (id) => id,
}));
jest.mock('../../src/data/helpers', () => ({ ...jest.requireActual('../../src/data/helpers'), useMongo: () => true }));

const { bulkCreateLookups, updateLookup } = require('../../src/data/lookups');

describe('lookups stay inside the caller organization', () => {
  it('ignores an orgId inside an imported row', async () => {
    await bulkCreateLookups(5, [{ orgId: 9, type: 'T', source: { id: 'a' }, target: { id: 'b' } }]);
    expect(rows).toEqual([expect.objectContaining({ orgId: 5 })]);
    expect(JSON.stringify(mockLookups.findOne.mock.calls[0][0])).not.toContain('9');
  });

  it('never moves a mapping to another organization', async () => {
    await updateLookup(5, 'x1', { orgId: 9, description: 'new' });
    expect(mockLookups.updateOne.mock.calls[0][1].$set).toMatchObject({ orgId: 5, description: 'new' });
  });
});
