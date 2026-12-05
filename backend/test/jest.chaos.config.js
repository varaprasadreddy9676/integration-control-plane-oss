'use strict';

module.exports = {
  rootDir: '..',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/tests/change-wakeup-chaos.test.js', '<rootDir>/test/tests/no-polling.guard.test.js'],
  moduleNameMapper: { '^mongodb$': '/Users/sai/Documents/GitHub/integration-control-plane/backend/node_modules/mongodb' },
  testTimeout: 20000,
  maxWorkers: 1,
};
