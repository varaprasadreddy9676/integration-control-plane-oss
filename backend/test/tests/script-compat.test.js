'use strict';

/** Saved scripts give what they gave before the sandbox was closed. See support/script-compat-cases.js. */

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const path = require('path');
const { cases, runCase } = require('../support/script-compat-cases');
const golden = require('../support/script-compat.golden.json');

describe('saved scripts keep their results', () => {
  it.each(cases.map((item) => [item.name, item]))('%s', async (name, item) => {
    const outcome = await runCase(item, path.join(__dirname, '../../src'));
    expect(JSON.parse(JSON.stringify(outcome))).toEqual(golden[name]);
  });
});
