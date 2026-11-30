---
id: POL-02
title: Access Control and Tenant Isolation Policy
owner: Engineering Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-01, CTRL-05, CTRL-06, CTRL-26]
---

# Access Control and Tenant Isolation Policy

## Purpose
Define role-based access control (RBAC), least-privilege boundaries, and multi-tenant organization (`orgId`) isolation rules for Integration Control Plane APIs, administrative actions, and scoped customer portals.

## Scope
Covers all Express API routers (`backend/src/routes/*`), authentication middleware (`backend/src/middleware/auth.js`), RBAC definitions (`backend/src/rbac/permissions.js`), personal access tokens (`api_keys`), shared static `API_KEY`, and portal access profiles (`portal_access_profiles`).

## Owner
Engineering Lead.

## Rules
1. **Unique Attribution (`CTRL-01`):** Interactive accounts require unique user records (`users` collection) and normalized email addresses. Integrations and automation should authenticate via scoped personal access tokens (`icp_pat_*` in `api_keys`) rather than the shared static `API_KEY`. When `API_KEY` is used, `API_KEY_ORG_IDS` must restrict allowed organizations.
2. **Router Authorization Boundary (`CTRL-05`):** Core routers must enforce permissions through `backend/src/routes/route-authorization.js` (`authorizeRouter`) and remain covered by `backend/test/tests/security-route-matrix.test.js`. Only `SUPER_ADMIN` may create `SUPER_ADMIN`/`ADMIN` users, assign global roles, read/clear `system-logs`, mutate global `/config/checkpoint`, or reveal integration credentials.
3. **No Sensitive Bulk Exports (`CTRL-05`):** `?includeSensitive=true` on integration exports (`routes/import-export.js`) must remain disabled and return an audited rejection.
4. **Strict Multi-Tenant Scoping (`CTRL-06`):** Non-cross-org callers must never access or mutate another organization via `?orgId=`, `tenantId`, duplicate `?orgId=` arrays, body `orgId`, or cleanup endpoints (`cleanupStuckRetryingLogs`, `deleteOldExecutionLogs`). Portal sessions must fail closed (`__portal_scope_blocked__`) when allowed integrations/tags resolve empty. `INBOUND_FALLBACK_ORG_ID` must remain unset in regulated multi-tenant deployments.
5. **Privileged & Break-Glass Access (`CTRL-26`):** `SUPER_ADMIN` impersonation (`POST /api/v1/auth/impersonate`), credential reveals, and MCP credential writes must be audited in `audit_logs`. Adding mandatory reason/ticket fields, shorter impersonation TTLs, and real-time break-glass alerts are tracked in `docs/compliance/controls.yaml`.
6. **Quarterly Access Reviews:** Administrators must review `SUPER_ADMIN`, `ADMIN`, `ORG_ADMIN`, active `api_keys`, and `portal_access_profiles` quarterly and immediately revoke departed personnel.

## Review Cycle
Reviewed quarterly and whenever RBAC permissions or route mounts change.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Engineering Lead | Initial access control and tenant isolation policy |
