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
  mongosh --quiet integration_gateway --eval '
    db.getSiblingDB("admin").auth(process.env.MONGO_ROOT_USERNAME, process.env.MONGO_ROOT_PASSWORD);
    const tenantCollections = [
      "integration_configs", "execution_logs", "delivery_attempts", "failed_deliveries", "dlq",
      "pending_events", "processed_events", "lookups", "scheduled_job_logs", "scheduled_integrations",
      "audit_logs", "alert_center_logs", "event_audit", "event_types", "event_source_configs", "source_checkpoints"
    ];
    for (const name of tenantCollections) {
      if (db.getCollectionNames().includes(name)) db.getCollection(name).deleteMany({ orgId: { $exists: true } });
    }
    db.users.deleteMany({ role: { $ne: "SUPER_ADMIN" } });
    db.organizations.deleteMany({});
    db.org_units.deleteMany({});
    print("Trial organization data removed; active super-admin accounts retained.");
  '
