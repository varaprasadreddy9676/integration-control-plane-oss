'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('default MongoDB compose starts and waits for the rs0 primary', () => {
  const compose = read('docker-compose.yml');
  const mongo = compose.match(/  mongodb:\n([\s\S]*?)(?=\n  [a-zA-Z_-]+:|\nvolumes:)/)?.[1];
  assert.ok(mongo, 'docker-compose.yml must define mongodb');
  assert.match(mongo, /docker-start-mongo\.sh/);
  assert.match(mongo, /docker-mongo-healthcheck\.sh/);
  assert.match(mongo, /entrypoint:.*docker-start-mongo\.sh/);
  assert.match(mongo, /local_secrets:\/run\/icp-secrets(?:\n|$)/);
  assert.match(read('scripts/docker-mongo-healthcheck.sh'), /db\.hello\(\)\.isWritablePrimary/);
  assert.equal((compose.match(/mongodb:\n\s+condition: service_healthy/g) || []).length, 2);
  assert.match(read('scripts/docker-start-mongo.sh'), /--replSet rs0/);
  assert.match(read('scripts/docker-start-mongo.sh'), /--bind_ip_all/);
  assert.match(read('scripts/docker-start-mongo.sh'), /rs\.initiate/);
  const secretInit = read('scripts/docker-init-secrets.sh');
  assert.match(secretInit, /if \[ -z "\$mongo_auth" \]; then mongo_auth=false; fi/);
  assert.match(secretInit, /replicaSet=rs0/);
  assert.doesNotMatch(secretInit, /directConnection=true/);
});

test('MongoDB-auth compose startup provisions and uses a private replica-set keyfile', () => {
  const start = read('scripts/docker-start-mongo.sh');
  assert.match(start, /MONGODB_AUTH_REQUIRED/);
  assert.match(start, /keyFile/);
  assert.match(start, /chmod 400/);
  assert.match(start, /chown mongodb:mongodb/);
  assert.match(start, /--keyFile.*\*\)\s*;;\s*\*\) set --/);
  assert.doesNotMatch(start, /--password/);
  assert.doesNotMatch(read('scripts/docker-mongo-healthcheck.sh'), /--password/);
});
