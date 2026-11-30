#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=/opt/icp
if [[ ${EUID} -ne 0 ]]; then echo 'Run this script as root.' >&2; exit 1; fi
archive=${1:-}
if [[ -z $archive || ! -f $archive ]]; then echo "Usage: $0 /opt/icp/backups/mongo-<timestamp>.archive.gz" >&2; exit 2; fi
read -r -p 'This overwrites demo database contents. Type RESTORE to continue: ' answer
[[ $answer == RESTORE ]] || { echo 'Restore cancelled.'; exit 1; }
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. ./.env
set +a
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T mongodb \
  sh -ec 'mongorestore --uri="mongodb://${MONGO_APP_USERNAME}:${MONGO_APP_PASSWORD}@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0" --archive --gzip --drop' <"$archive"
