'use strict';

const { mapIntegrationFromMongo } = require('../../src/data/helpers');

describe('saved response rules', () => {
  const doc = { _id: { toString: () => 'a' }, orgId: 1 };

  it('reach the sender', () => {
    const responseRules = [{ status: [200], bodyPath: 'response.status', equals: true, outcome: 'SUCCESS' }];
    expect(mapIntegrationFromMongo({ ...doc, responseRules }).responseRules).toEqual(responseRules);
  });

  it('are null when none are saved', () => {
    expect(mapIntegrationFromMongo(doc).responseRules).toBeNull();
  });
});
