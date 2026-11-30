---
id: POL-08
title: Data Retention and Deletion Policy
owner: Data Protection Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-12, CTRL-13]
---

# Data Retention and Deletion Policy

## Purpose
Define retention schedules, automated expiry expectations, organization offboarding rules, and data-subject erasure/portability procedures to support GDPR Art. 5/17/20, India DPDP Act Sec. 8(7)/12, and HIPAA documentation retention.

## Scope
Covers all MongoDB collections, ClickHouse `delivery_logs` / `delivery_attempts` tables, rotated disk logs (`/app/logs`), and export files.

## Owner
Data Protection Lead.

## Rules
1. **Current Automated TTL Baseline (`CTRL-12`):**
   - MongoDB enforces global TTLs on `processed_events` (6h), `pending_events` completed/failed (7d), `error_logs` / `stage_runs` / `stage_jobs` / `stage_shadow` / `delivery_follow_ups` (30d), and `delivery_attempts` / `alert_center_logs` / `scheduled_job_logs` / resolved `failed_deliveries` (90d).
   - ClickHouse (`clickhouse/schema.js`) enforces 30-day TTL on 13 payload/metadata columns and 13-month row TTL.
   - Rotating backend file logs (`logger.js`) retain up to 14 days compressed.
2. **Known Primary Retention Gaps (`CTRL-12`):** `backend/src/mongodb.js` currently drops `ttl_idx` on `execution_logs` and `event_audit`, `cleanupOldData()` is a no-op, and `organizations` lacks per-org retention configuration. Until automated per-org TTL enforcement ships (tracked in `docs/compliance/controls.yaml`), operators must execute approved, scoped maintenance purges (`deleteOldExecutionLogs(orgId, daysOld)`) on contractual schedules.
3. **Audit Log Retention:** Security `audit_logs` should be retained for at least 1 year (SOC 2) and up to 6 years for HIPAA-covered administrative documentation, archived to immutable offsite storage where long-term retention is required.
4. **Data Subject Erasure & Portability (`CTRL-13`):**
   - Policy SLA: Verified GDPR Art. 17/20 and DPDP Sec. 12 subject requests must be fulfilled within 30 calendar days.
   - Product gap: No automated patient/subject erasure or portability endpoint exists across MongoDB and ClickHouse (`CTRL-13` in `controls.yaml`). Until implemented, operators must follow an approved manual query-and-purge procedure across MongoDB and ClickHouse (`ALTER TABLE ... DELETE`) with verification logged.
5. **Organization Offboarding:** `DELETE /api/v1/admin/orgs/:orgId` removes `organizations` and `org_units` and (with `force=true`) deactivates dependent users and integrations (`CTRL-13`), but does not purge historical logs or secrets. Offboarding requires a follow-up purge of org-scoped collections and ClickHouse rows.

## Review Cycle
Reviewed quarterly and whenever retention schedules or legal mandates change.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Data Protection Lead | Initial data retention and deletion policy |
