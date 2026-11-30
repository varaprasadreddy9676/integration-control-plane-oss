#!/bin/sh
set -eu
if [ -r /run/icp-secrets/secrets.env ]; then
  set -a
  . /run/icp-secrets/secrets.env
  set +a
fi
if [ "${MONGODB_AUTH_REQUIRED:-false}" = "true" ]; then
  mongosh --quiet --host 127.0.0.1 \
    --eval 'const admin=db.getSiblingDB("admin"); if (admin.auth(process.env.MONGO_ROOT_USERNAME,process.env.MONGO_ROOT_PASSWORD).ok !== 1) quit(1); quit(admin.hello().isWritablePrimary ? 0 : 1)'
else
  mongosh --quiet --host 127.0.0.1 \
    --eval 'quit(db.hello().isWritablePrimary ? 0 : 1)'
fi
