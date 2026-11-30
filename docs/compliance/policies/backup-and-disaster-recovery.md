---
id: POL-09
title: Backup and Disaster Recovery Policy
owner: Infrastructure Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-14]
---

# Backup and Disaster Recovery Policy

## Purpose
Ensure configuration, operational state, and required history can be recovered cleanly after infrastructure failure, corruption, or accidental deletion, without exposing secrets alongside data backups.

## Scope
Applies to MongoDB (`integration_gateway` / `integration_gateway`), ClickHouse (rebuilt from MongoDB by default), `.env` / `GATEWAY_SECRET_KEY` escrow, and recovery runbooks.

## Owner
Infrastructure Lead.

## Rules
1. **Separation of Keys and Backups:** Database backups must never contain `GATEWAY_SECRET_KEY`, `.env` files, or backup passphrases (`docs/design/deployment-and-data-protection.md`). `GATEWAY_SECRET_KEY` must be stored separately in the operator's secrets vault/password manager.
2. **Backup Scope & Consistency:**
   - MongoDB is the source of truth; ClickHouse is treated as a derived analytics copy rebuilt via backfill (`clickhouse-backfill.js`) unless explicitly backed up.
   - Live MongoDB volumes must never be copied raw while running; consistent `mongodump --oplog` (replica set) or per-database dumps must be used.
3. **Current Product Gap (`CTRL-14`):** Automated backup, restore, and restore-verification workflows are not implemented. Deployments must provide their own encrypted backups, key escrow, and restore drills until those product capabilities exist.
4. **Restore Verification & Targets:** Target architecture recovery objectives in `docs/design/deployment-and-data-protection.md` specify daily backups (RPO <= 24h) and weekly automated scratch restore verification. Until automated restore drills are running in CI/staging, RTO/RPO figures must be marked unverified and never promised contractually beyond actual tested capability.
5. **No Raw Dumps in Git:** Operational or pre-migration dumps must be stored in encrypted S3/offsite backup storage, never committed under `artifacts/` or anywhere in version control.

## Review Cycle
Reviewed quarterly and after every backup or restore test.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Infrastructure Lead | Initial backup and disaster recovery policy |
