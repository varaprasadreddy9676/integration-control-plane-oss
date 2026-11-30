'use strict';

// MongoDB driver 7.7 loads Node's os module through dynamic import. Jest's VM
// does not enable dynamic imports by default, so the driver's metadata promise
// silently becomes empty and MongoDB rejects its handshake. Keep the installed
// driver 7 implementation, supplying the built-in os adapter only in Jest.
const driver = jest.requireActual('../../node_modules/mongodb/lib/index.js');
const os = require('os');

class JestCompatibleMongoClient extends driver.MongoClient {
  constructor(uri, options = {}) {
    super(uri, {
      ...options,
      runtimeAdapters: {
        ...options.runtimeAdapters,
        os: options.runtimeAdapters?.os || os,
      },
    });
  }
}

module.exports = { ...driver, MongoClient: JestCompatibleMongoClient };
