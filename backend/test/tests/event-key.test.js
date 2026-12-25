'use strict';

const { generateEventKey } = require('../../src/utils/event-utils');

describe('event key', () => {
  it.each(['id', 'patientRID', 'billId'])('tells apart two events that share %s', (field) => {
    const first = generateEventKey('LAB_RESULT', { [field]: 7, result: 'A' }, 1);
    expect(generateEventKey('LAB_RESULT', { [field]: 7, result: 'B' }, 1)).not.toBe(first);
    expect(generateEventKey('LAB_RESULT', { [field]: 7, result: 'A' }, 1)).toBe(first);
  });
});
