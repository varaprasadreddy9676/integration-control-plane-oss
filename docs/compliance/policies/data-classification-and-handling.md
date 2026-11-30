---
id: POL-07
title: Data Classification and Handling Policy
owner: Data Protection Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-08, CTRL-10, CTRL-17]
---

# Data Classification and Handling Policy

## Purpose
Classify all data processed and stored by the Integration Control Plane into clear protection tiers and define handling rules across storage, logging, export, and transit.

## Scope
Applies to all MongoDB collections, ClickHouse tables, external MySQL/Kafka event sources, local disk logs (`/app/logs`), backups, and developer/operator workflows.

## Owner
Data Protection Lead.

## Rules
1. **Data Sensitivity Tiers:**
   - **Tier 1 — Restricted Secrets & Keys:** `GATEWAY_SECRET_KEY`, `JWT_SECRET`, `API_KEY`, `api_keys` hashes, integration credentials (`enc:v1:...`), `gateway_secrets`, `credential_placeholders`, `alert_channels` secrets. Must be AES-256-GCM encrypted or SHA-256 hashed, masked on read/UI/logs, and never committed to git (`CTRL-10`, `CTRL-17`).
   - **Tier 2 — Regulated Personal & Health Data (PHI/PII):** Patient names, MRNs, phone numbers, emails, DOBs, clinical visit/appointment/billing payloads entering `execution_logs`, `delivery_attempts`, `event_audit`, `failed_deliveries`, `scheduled_integrations`, `held_outbound_deliveries`, `pending_events`, `pending_deliveries`, `lookups`, and ClickHouse `delivery_logs`. Must be isolated by `orgId`, minimized via `stages/redaction.js` (`CTRL-08`), and protected by volume/host encryption (`CTRL-10`).
   - **Tier 3 — Configuration & Audit Metadata:** `organizations`, `org_units`, `users`, `roles`, `integration_configs`, `integration_revisions`, `audit_logs`, `admin_audit`. Protected by RBAC and backup policies.
   - **Tier 4 — Ephemeral / Derived Operational Data:** `processed_events`, `rate_limits`, locks, `clickhouse` derived analytics copies.
2. **Backup Classification Alignment:** Aligns with `docs/design/deployment-and-data-protection.md` classes (`configuration`, `state`, `history`, `ephemeral`, `derived`).
3. **PHI/PII Minimization (`CTRL-08`):** Healthcare and regulated tenants must configure `ui_config.redaction` paths/keys (e.g., `patientName`, `phone`, `mobile`, `email`, `mrn`, `dob`) and consider `INBOUND_MINIMAL_LOGGING=true` where full inbound payload storage is unnecessary. Known gaps where secondary collections and stdout logs store unredacted payloads are tracked in `docs/compliance/controls.yaml`.
4. **Prohibition on Live PHI in Non-Production:** Production PHI/PII dumps must never be copied into development laptops, test suites, or git repositories (never copy live personal data into development or test environments).

## Review Cycle
Reviewed quarterly and whenever new collections or payload stores are introduced.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Data Protection Lead | Initial data classification and handling policy |
