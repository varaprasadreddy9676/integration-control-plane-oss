#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=/opt/icp
RUN_NOW=false
[[ ${1:-} != --now ]] || RUN_NOW=true
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. ./.env
set +a
if [[ ${DEMO_BACKUPS_ENABLED:-true} != true && $RUN_NOW != true ]]; then
  echo 'Nightly backups are disabled for this install.'
  exit 0
fi
mkdir -p "$ROOT/backups"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
target="$ROOT/backups/mongo-$stamp.archive.gz"
temporary="$target.tmp"
exec 9>"$ROOT/.backup.lock"
flock -n 9 || { echo 'Another backup or restore is already running.' >&2; exit 1; }
trap 'rm -f "$temporary"' EXIT

docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T mongodb sh -ec '
  config=$(mktemp); trap "rm -f \"$config\"" EXIT; chmod 600 "$config"
  printf "uri: mongodb://%s:%s@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0\\n" "$MONGO_APP_USERNAME" "$MONGO_APP_PASSWORD" >"$config"
  mongodump --config "$config" --archive --gzip
' >"$temporary"
test -s "$temporary"
gzip -t "$temporary"
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T mongodb sh -ec '
  config=$(mktemp); trap "rm -f \"$config\"" EXIT; chmod 600 "$config"
  printf "uri: mongodb://%s:%s@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0\\n" "$MONGO_APP_USERNAME" "$MONGO_APP_PASSWORD" >"$config"
  mongorestore --dryRun --config "$config" --archive --gzip
' <"$temporary"
mv "$temporary" "$target"
chmod 600 "$target"
find "$ROOT/backups" -type f -name 'mongo-*.archive.gz' -mtime +6 -delete

if [[ -n ${RCLONE_REMOTE:-} ]]; then
  command -v rclone >/dev/null || { echo 'RCLONE_REMOTE is set, but rclone is not installed.' >&2; exit 1; }
  rclone copyto "$target" "${RCLONE_REMOTE%/}/$(basename "$target")"
fi
