'use strict';

const mockUpdateOne = jest.fn(async () => ({}));
jest.mock('../../src/mongodb', () => ({
  isConnected: () => true,
  getDbSafe: async () => ({ collection: () => ({ updateOne: mockUpdateOne, findOne: async () => ({}) }) }),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/data/helpers', () => ({ useMongo: () => true }));

it('resetting alert settings keeps the other overrides of the organization', async () => {
  const { clearUiConfigOverride } = require('../../src/data/ui-config');
  expect(await clearUiConfigOverride(7)).toBe(true);
  expect(mockUpdateOne).toHaveBeenCalledWith(
    { orgId: 7 },
    { $unset: { 'notifications.failureEmailReports': '' }, $set: { updatedAt: expect.any(Date) } }
  );
});

it('saves the default config when the editor sends the whole document back', async () => {
  mockUpdateOne.mockClear();
  const { updateUiConfigDefault } = require('../../src/data/ui-config');
  await updateUiConfigDefault({ _id: 'default', createdAt: 'x', updatedAt: 'y', worker: { a: 1 } });
  const [, update] = mockUpdateOne.mock.calls[0];
  // MongoDB refuses one field in both $set and $setOnInsert.
  expect(update.$set).toEqual({ worker: { a: 1 }, updatedAt: expect.any(Date) });
});
