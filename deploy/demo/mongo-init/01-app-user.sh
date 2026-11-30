#!/bin/bash
set -eu

mongosh --quiet --authenticationDatabase admin \
  --username "$MONGO_INITDB_ROOT_USERNAME" \
  --password "$MONGO_INITDB_ROOT_PASSWORD" \
  "$MONGO_INITDB_DATABASE" <<'MONGO'
const username = process.env.MONGO_APP_USERNAME;
const password = process.env.MONGO_APP_PASSWORD;
if (!username || !password) throw new Error('Mongo application credentials are missing');
db.createUser({ user: username, pwd: password, roles: [{ role: 'readWrite', db: 'integration_gateway' }] });
MONGO
