#!/bin/sh
set -eu
set -a
. /run/icp-secrets/secrets.env
set +a
export CLICKHOUSE_PASSWORD
exec /entrypoint.sh
