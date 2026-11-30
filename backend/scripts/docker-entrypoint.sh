#!/bin/sh
set -eu
if [ -r /run/icp-secrets/secrets.env ]; then
  set -a
  . /run/icp-secrets/secrets.env
  set +a
fi
exec "$@"
