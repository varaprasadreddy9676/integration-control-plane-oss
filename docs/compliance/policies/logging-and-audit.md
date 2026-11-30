---
id: POL-06
title: Logging and Audit Trail Policy
owner: Engineering Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-07, CTRL-08]
---

# Logging and Audit Trail Policy

## Purpose
Ensure security-relevant administrative, authentication, and data actions are reliably recorded in `audit_logs`, while preventing unauthorized exposure of credentials or unminimized PHI/PII in operational logs.

## Scope
Covers `backend/src/services/audit-logger.js`, `backend/src/middleware/audit.js`, `backend/src/routes/audit.js`, `backend/src/services/mcp-audit.js`, `backend/src/logger.js`, `backend/src/data/logs.js`, `backend/src/data/execution-logs.js`, and optional ClickHouse log shipping.

## Owner
Engineering Lead.

## Rules
1. **Audit Events Recorded (`CTRL-07`):** `audit_logs` must record login successes/failures, `SUPER_ADMIN` impersonation, credential reveals, denied sensitive exports, user/role/permission changes, API key lifecycle events, and integration/organization mutations with actor ID, email, role, `orgId`, timestamp, and outcome.
2. **Audit Access & Export:** Reading and exporting `audit_logs` (`/api/v1/admin/audit/logs`, `/api/v1/admin/audit/export`) is restricted by `admin:audit_logs` permission.
3. **Log Integrity & Completeness Gaps (`CTRL-07`):** Audit records must never be edited or deleted in place (`admin_audit` mutation, missing hash-chaining, missing GET PHI-read audit, missing logout event, and direct `X-Forwarded-For` trust in `middleware/audit.js` are tracked in `docs/compliance/controls.yaml`). Regulated deployments must ship MongoDB `audit_logs` to an append-only external SIEM until native hash chaining is implemented.
4. **Operational Log Masking (`CTRL-08`):** Stage HTTP recordings must use `stages/mask.js`, and regulated tenants must configure org-wide `ui_config.redaction` paths/keys (`stages/redaction.js`) so `redactForStorage` scrubs PHI/PII before writing `execution_logs` and `delivery_attempts`. Redacted logs must not be replayed (`stages/redaction.js` guard).

5. **Bounded Log Bodies:** Before persistence, log and audit bodies are redacted and then capped at 256 KiB per field and 1 MiB of body data per document by `utils/bounded-body.js`. A truncation marker carries the original byte count and SHA-256 digest. See `docs/guides/clickhouse-log-store.md`; delivery payloads remain complete in the live delivery path.
5. **Prohibition on Tampering:** Production log rows must never be manually relabeled as `SUCCESS` without explicit owner authorization and archival of original error metadata (preserve the original event and error metadata).

## Review Cycle
Reviewed quarterly and after any audit or logging schema change.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Engineering Lead | Initial logging and audit trail policy |
