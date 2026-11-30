'use strict';

// Unit and integration tests without explicit real-Mongo variables never target
// the developer's default local database. Real-Mongo suites use a dedicated
// throwaway port through STAGE_MONGO_TEST_URI.
const configured = process.env.MONGODB_URI;
if (configured) {
  try {
    const parsed = new URL(configured);
    if (parsed.port === '27017' || (!parsed.port && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname))) {
      throw new Error('Jest refuses MONGODB_URI on the default local MongoDB port; use a throwaway port.');
    }
  } catch (error) {
    if (error.message.includes('refuses MONGODB_URI')) throw error;
  }
} else {
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/jest_scratch';
}
if (!process.env.MONGODB_DATABASE) process.env.MONGODB_DATABASE = `jest_scratch_${process.pid}`;
