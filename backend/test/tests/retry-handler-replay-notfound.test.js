jest.mock('../../src/data', () => ({ getLogById: jest.fn().mockResolvedValue(null) }));
const { replayEvent } = require('../../src/processor/retry-handler');

test('replay of a log that does not exist for this org is a 404, not a 500', async () => {
  await expect(replayEvent('6b0ba9b3d36e75d7b6f281e6', 24, {})).rejects.toMatchObject({ statusCode: 404 });
});
