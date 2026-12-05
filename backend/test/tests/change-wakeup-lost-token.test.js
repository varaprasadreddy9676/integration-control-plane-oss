'use strict';

const { createMongoChangeWakeup } = require('../../src/services/mongo-change-wakeup');

// A saved stream position MongoDB no longer has ("resume token was not found", code 280) used to be retried
// forever, so the queue never reconnected and work waited until something else happened.
test('drops a resume token MongoDB cannot find, reconnects and runs the catch-up scan', async () => {
  const checkpointUpdates = [];
  let watchCalls = 0;
  const idleStream = () => {
    let release;
    return {
      tryNext: async () => null,
      [Symbol.asyncIterator]() { return { next: () => new Promise((resolve) => { release = () => resolve({ done: true }); }) }; },
      close: async () => { if (release) release(); },
    };
  };
  const db = {
    collection(name) {
      if (name === 'realtime_checkpoints') {
        return {
          findOne: async () => (checkpointUpdates.some((u) => u.$unset) ? {} : { resumeToken: { _data: 'gone' } }),
          updateOne: async (_filter, update) => { checkpointUpdates.push(update); return { matchedCount: 1 }; },
        };
      }
      return {
        watch: (_pipeline, options) => {
          watchCalls += 1;
          if (options.resumeAfter) {
            throw Object.assign(new Error('cannot resume stream; the resume token was not found'), { code: 280 });
          }
          return idleStream();
        },
      };
    },
  };
  const changes = [];
  const wakeup = createMongoChangeWakeup({
    collection: 'queue',
    checkpointId: 'lost-token-test',
    getDb: async () => db,
    onChange: async (change, meta) => { changes.push(meta); },
    wait: async () => {},
    logger: () => {},
    enabled: true,
  });
  wakeup.start();
  const deadline = Date.now() + 5000;
  while (!changes.some((meta) => meta?.catchUp) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  await wakeup.stop();

  expect(checkpointUpdates.some((update) => update.$unset && 'resumeToken' in update.$unset)).toBe(true);
  expect(watchCalls).toBeGreaterThanOrEqual(2);
  expect(changes.some((meta) => meta?.catchUp)).toBe(true);
});
