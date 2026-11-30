#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=/opt/icp
if [[ ${EUID} -ne 0 ]]; then echo 'Run this script as root.' >&2; exit 1; fi
archive=${1:-}
if [[ -z $archive || ! -f $archive ]]; then echo "Usage: $0 /opt/icp/backups/mongo-<timestamp>.archive.gz" >&2; exit 2; fi
gzip -t "$archive"
read -r -p 'This overwrites demo database contents. Type RESTORE to continue: ' answer
[[ $answer == RESTORE ]] || { echo 'Restore cancelled.'; exit 1; }
cd "$ROOT"
exec 9>"$ROOT/.backup.lock"
flock -n 9 || { echo 'Another backup or restore is already running.' >&2; exit 1; }
set -a
# shellcheck disable=SC1091
. ./.env
set +a
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T mongodb sh -ec '
  config=$(mktemp); trap "rm -f \"$config\"" EXIT; chmod 600 "$config"
  printf "uri: mongodb://%s:%s@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0\\n" "$MONGO_APP_USERNAME" "$MONGO_APP_PASSWORD" >"$config"
  mongorestore --dryRun --config "$config" --archive --gzip
' <"$archive"
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml stop backend
restart_backend() { docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d backend >/dev/null; }
trap restart_backend EXIT
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T mongodb \
  sh -ec 'config=$(mktemp); trap "rm -f \"$config\"" EXIT; chmod 600 "$config"; printf "uri: mongodb://%s:%s@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0\\n" "$MONGO_APP_USERNAME" "$MONGO_APP_PASSWORD" >"$config"; mongorestore --config "$config" --archive --gzip --drop' <"$archive"
