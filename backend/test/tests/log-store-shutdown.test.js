'use strict';

const { stopLogStoreBeforeMongo } = require('../../src/log-store/shutdown');

test('releases the shipper lease before closing MongoDB', async () => {
  const calls = [];
  await stopLogStoreBeforeMongo({ shutdown: async () => calls.push('shipper-stop-and-lease-release') }, { close: async () => calls.push('mongo-close') });
  expect(calls).toEqual(['shipper-stop-and-lease-release', 'mongo-close']);
});
