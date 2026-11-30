#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=/opt/icp
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. ./.env
set +a
mkdir -p "$ROOT/backups"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
target="$ROOT/backups/mongo-$stamp.archive.gz"

docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T mongodb \
  sh -ec 'mongodump --uri="mongodb://${MONGO_APP_USERNAME}:${MONGO_APP_PASSWORD}@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0" --archive --gzip' >"$target"
chmod 600 "$target"
find "$ROOT/backups" -type f -name 'mongo-*.archive.gz' -mtime +6 -delete

if [[ -n ${RCLONE_REMOTE:-} ]]; then
  command -v rclone >/dev/null || { echo 'RCLONE_REMOTE is set, but rclone is not installed.' >&2; exit 1; }
  rclone copyto "$target" "${RCLONE_REMOTE%/}/$(basename "$target")"
fi
