---
id: POL-05
title: Secrets Management Policy
owner: Security & Compliance Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-17]
---

# Secrets Management Policy

## Purpose
Prevent exposure of cryptographic keys, API tokens, database credentials, and third-party partner secrets in source control, environment templates, logs, exports, or runtime scripts.

## Scope
Applies to all repositories, `.env*` files, `artifacts/`, `backend/src/scripts/`, `backend/src/services/`, `tools/`, CI/CD workflows, and operator workstations.

## Owner
Security & Compliance Lead.

## Rules
1. **Zero Secrets in Source Control (`CTRL-17`):** Production database dumps (`.bson`, `.metadata.json`, live config JSON exports), `.env` files, private keys, and plaintext passwords must never be committed to git. `.gitignore` exclusions for `artifacts/*backup*/` and `*.bson` must remain intact. Existing hardcoded credentials in legacy seed scripts (`seed-agdiagnostics-org10001.js`, `update-unity-email-profiles.js`) and historical git cleanup are tracked in `controls.yaml`.
2. **Environment Isolation:** Each environment (development, validation, production) must maintain independent `GATEWAY_SECRET_KEY`, `JWT_SECRET`, `API_KEY`, and `CLICKHOUSE_PASSWORD` values. Never copy raw encrypted MongoDB documents across environments (never copy encrypted database documents between environments).
3. **Data Source & Script Secret Access:** Tenant-authored data sources must reference only per-organization encrypted secrets via `{{secret.KEY}}` (`data-source-executor.js`); `{{env.*}}` process environment expansion must remain disabled.
4. **API & UI Masking:** All integration configuration reads and exports must pass through `maskIntegrationSecrets` (`utils/integration-secrets.js`). `tools/leak-audit/audit.mjs` must pass in CI on every change.
5. **Operator Hygiene:** Never paste live keys, passwords, or `.env` contents into tickets, chat, AI prompts, or repo docs. Any credential suspected of exposure in logs, chat, or git must be rotated immediately.

## Review Cycle
Reviewed quarterly and immediately after any credential leak event.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Security & Compliance Lead | Initial secrets management policy |
