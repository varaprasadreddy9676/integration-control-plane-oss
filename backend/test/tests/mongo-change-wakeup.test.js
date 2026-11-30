const { createMongoChangeWakeup } = require('../../src/services/mongo-change-wakeup');

describe('Mongo change-stream wakeup', () => {
  it('resumes from its persisted token and wakes from the durable notification', async () => {
    const changes = [{ _id: { token: 2 }, operationType: 'insert' }];
    const watched = [];
    const checkpoint = { resumeToken: { token: 1 } };
    const collection = {
      watch: (pipeline, options) => {
        watched.push({ pipeline, options });
        return {
          tryNext: async () => null,
          async *[Symbol.asyncIterator]() { yield* changes; },
          close: async () => {},
        };
      },
    };
    const checkpoints = {
      findOne: async () => checkpoint,
      updateOne: async (_filter, update) => { checkpoint.resumeToken = update.$set.resumeToken; },
    };
    const db = { collection: (name) => name === 'realtime_checkpoints' ? checkpoints : collection };
    const onChange = jest.fn();
    const wakeup = createMongoChangeWakeup({
      collection: 'pending_events', checkpointId: 'test-11', onChange,
      getDb: async () => db, enabled: true, wait: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 1))), logger: () => {},
    });

    const running = wakeup.start();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await wakeup.stop();
    await running;

    expect(watched[0].options.resumeAfter).toEqual({ token: 1 });
    expect(onChange).toHaveBeenCalledWith(changes[0]);
    expect(checkpoint.resumeToken).toEqual({ token: 2 });
  });

  it('cancels a standalone-server backoff promptly during shutdown', async () => {
    let waitStarted;
    const waiting = new Promise((resolve) => { waitStarted = resolve; });
    const wakeup = createMongoChangeWakeup({
      collection: 'pending_events', checkpointId: 'standalone-test', onChange: jest.fn(),
      getDb: async () => { throw new Error('replica set required'); },
      enabled: true,
      wait: () => { waitStarted(); return new Promise(() => {}); },
      logger: () => {},
    });

    const running = wakeup.start();
    await waiting;
    await wakeup.stop();
    await expect(running).resolves.toBeUndefined();
  });
});
