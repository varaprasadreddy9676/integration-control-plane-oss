'use strict';

const { fairRetryOrder } = require('../../src/data/delivery');

test('interleaves retry candidates by tenant while preserving each tenant order', () => {
  const candidates = [
    { _id: 'a1', orgId: 1 },
    { _id: 'a2', orgId: 1 },
    { _id: 'a3', orgId: 1 },
    { _id: 'b1', orgId: 2 },
    { _id: 'b2', orgId: 2 },
    { _id: 'c1', orgId: 3 },
  ];

  expect(fairRetryOrder(candidates).map((row) => row._id)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'a3']);
});
