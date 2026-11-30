#!/usr/bin/env bash
set -Eeuo pipefail
if [[ ${EUID} -ne 0 ]]; then echo 'Run this script as root.' >&2; exit 1; fi
if [[ ${1:-} != --yes ]]; then echo 'Usage: reset-demo.sh --yes (removes all organization data and non-super-admin users)' >&2; exit 2; fi
cd /opt/icp
set -a
# shellcheck disable=SC1091
. ./.env
set +a
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T mongodb \
  mongosh --quiet --username "$MONGO_ROOT_USERNAME" --password "$MONGO_ROOT_PASSWORD" \
  --authenticationDatabase admin integration_gateway --eval '
    for (const name of db.getCollectionNames()) {
      if (name === "users") db.users.deleteMany({ role: { $ne: "SUPER_ADMIN" } });
      else if (!name.startsWith("system.")) db.getCollection(name).deleteMany({});
    }
    db.organizations.deleteMany({});
    db.org_units.deleteMany({});
    print("Trial organization data removed; active super-admin accounts retained.");
  '
