'use strict';

// The console's visual field mapper saves a generated SCRIPT. This runs that exact script (from the
// shared fixture the frontend test also checks) through the delivery transformer.
const path = require('path');
const contract = require(path.join(__dirname, '../../../frontend/src/tests/fixtures/visual-mapper-contract.json'));
const { applyTransform } = require('../../src/services/transformer');

describe('visual mapper contract', () => {
  it('produces on delivery exactly what the console preview showed', async () => {
    const integration = { orgId: 1, transformationMode: 'SCRIPT', transformation: { script: contract.script } };
    const result = await applyTransform(integration, contract.payload, { orgId: 1 });
    expect(result).toEqual(contract.expected);
  });
});
