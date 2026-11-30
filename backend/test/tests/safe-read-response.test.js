'use strict';

const { Response } = global;
const { safeRead } = require('../../src/utils/event-utils');

test('shares the first response body read with later trace consumers', async () => {
  const response = new Response('{"accepted":true}', { status: 200 });
  await expect(safeRead(response)).resolves.toBe('{"accepted":true}');
  await expect(safeRead(response)).resolves.toBe('{"accepted":true}');
});
