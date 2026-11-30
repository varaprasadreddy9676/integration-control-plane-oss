---
id: POL-14
title: Information Security Risk Assessment Policy and Register
owner: Security & Compliance Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-02, CTRL-03, CTRL-04, CTRL-09, CTRL-12, CTRL-13, CTRL-14, CTRL-18, CTRL-27]
---

# Information Security Risk Assessment Policy and Register

## Purpose
Define how security and privacy risks to Integration Control Plane are identified, scored (Likelihood x Impact), mitigated, accepted, and tracked against `docs/compliance/controls.yaml`.

## Scope
Applies to all technical components, operational processes, deployment topologies, and audit findings for the platform.

## Owner
Security & Compliance Lead.

## Rules
1. **Risk Scoring Methodology:**
   - **Likelihood:** High (3), Medium (2), Low (1).
   - **Impact:** Critical (4 — multi-tenant breach/RCE/data loss), High (3 — single-tenant PHI/credential exposure), Medium (2 — degraded availability or limited disclosure), Low (1 — minor hardening gap).
   - **Risk Score (L x I):** Critical (12), High (8–9), Medium (4–6), Low (1–3).
2. **Risk Treatment Options:** Mitigate (engineering/process fix), Transfer (contractual shared responsibility), Avoid (disable feature in regulated deployments), or Accept (explicit executive sign-off with expiry date, never for Critical unmitigated risks in regulated customer deployments).
3. **Populated Risk Register (Grounded in Audit & Current Checkout):**
   Each row references its authoritative control in `docs/compliance/controls.yaml` rather than duplicating mutable control statuses.

| Risk ID | Risk Description | Control Ref | Likelihood | Impact | Score | Current Mitigations & Treatment Plan | Owner |
|---|---|---|---|---|---|---|---|
| **RSK-01** | Password-only interactive and `SUPER_ADMIN` logins without MFA allow credential-stuffing or phished password takeover. | `CTRL-02` | High (3) | Critical (4) | **12 (Critical)** | Mitigate: Require VPN/bastion/SSO MFA in front of admin console immediately; implement native TOTP/WebAuthn + role-based MFA enforcement. | Engineering Lead |
| **RSK-02** | Third-party dependencies and container operating-system packages can acquire vulnerabilities between releases; image scanning and SBOM generation are not yet automated. | `CTRL-18` | High (3) | Medium (2) | **6 (Medium)** | Mitigate: keep npm audit gates blocking, remediate high/critical findings, add container scanning and SBOM generation. | Infrastructure Lead |
| **RSK-03** | Automated encrypted backup, restore, and restore-verification workflows are not implemented. | `CTRL-14` | Medium (2) | Critical (4) | **8 (High)** | Mitigate: Provide encrypted backups and tested restore procedures for each deployment; implement automated backup and restore workflows. | Infrastructure Lead |
| **RSK-04** | Lack of server-side JWT revocation (`/auth/logout` / `tokenVersion`), idle timeout, fail-open `isUserActive`, and `localStorage` token storage extend hijack windows. | `CTRL-04` | Medium (2) | Critical (4) | **8 (High)** | Mitigate: Add `tokenVersion` checks (including portal API requests), fail-closed DB check, `/auth/logout`, idle timeout, and `httpOnly` cookie/memory storage. | Engineering Lead |
| **RSK-05** | Weak password policy (`>=6` on change, no minimum on create), no account lockout, and spoofable `X-Forwarded-For` rate limiting allow brute-force attacks. | `CTRL-03`, `CTRL-20` | High (3) | High (3) | **9 (High)** | Mitigate: Enforce >=12 char passwords, account lockout, dedicated `/auth/login` limiter, and `TRUST_PROXY`-aware client IP resolution. | Engineering Lead |
| **RSK-06** | Unbounded PHI retention (`execution_logs`/`event_audit` TTLs dropped, no-op `cleanupOldData`) and lack of subject erasure across MongoDB/ClickHouse breach GDPR/DPDP retention limits. | `CTRL-12`, `CTRL-13` | High (3) | High (3) | **9 (High)** | Mitigate: Add per-org `retentionDays`, implement `cleanupOldData()` + ClickHouse delete propagation, and add subject export/erasure endpoints. | Data Protection Lead |
| **RSK-07** | Default `ui_config.redaction` is empty and secondary collections/stdout logs store unmasked PHI/PII and outbound headers. | `CTRL-08` | High (3) | High (3) | **9 (High)** | Mitigate: Configure default PHI redaction policies for regulated orgs; extend `redactForStorage` and `maskLogSecrets` to all PHI collections, CSV exports, and logs. | Engineering Lead |
| **RSK-08** | Default HTTP listeners (`enforceHttps: false`) and unencrypted internal DB/ClickHouse/Kafka links risk plaintext transit if deployed without proxy/DB TLS. | `CTRL-09` | Medium (2) | High (3) | **6 (Medium)** | Mitigate: Mandate TLS-terminating reverse proxy/ALB and enable TLS on MongoDB/ClickHouse/MySQL/Kafka in regulated environments. | Infrastructure Lead |
| **RSK-09** | Missing automated real-time security alerts (`401/403` bursts, impersonation, credential reveals, decryption failures) delay breach detection. | `CTRL-27`, `CTRL-07` | Medium (2) | High (3) | **6 (Medium)** | Mitigate: Implement security alert watchers + `auth-canary` schedule + hash-chained `audit_logs` + SIEM shipping. | Security Lead |
| **RSK-10** | Legacy `url-fetcher.js` / proxy HTTP paths, Node `vm` (`secure-vm.js`), unisolated `node-script-runner.js`, and SQL interpolation paths create residual injection/SSRF exposure. | `CTRL-21`, `CTRL-22` | Medium (2) | Critical (4) | **8 (High)** | Mitigate: Route all outbound HTTP through `stages/http/client.js`, deploy `stage-runner` sidecar in prod compose, retire `secure-vm.js`, harden SQL/Zod validation. | Engineering Lead |
| **RSK-11** | Hardcoded passwords in two legacy seed scripts and git history dumps create residual secret exposure if not rotated and purged. | `CTRL-17` | Medium (2) | High (3) | **6 (Medium)** | Mitigate: Remove literals from `seed-agdiagnostics-org10001.js` and `update-unity-email-profiles.js`, rotate affected credentials, rewrite history, enable `gitleaks`. | Security Lead |
| **RSK-12** | Absence of platform consent/purpose ledger and geographic data residency routing limits GDPR/DPDP automated enforcement. | `CTRL-31`, `CTRL-32` | Medium (2) | Medium (2) | **4 (Medium)** | Transfer/Mitigate: Deploy single-region instances per jurisdiction; add consent suppression and region-pinning controls on roadmap. | Data Protection Lead |

4. **Cadence:** Risk register is re-scored quarterly or after major architecture changes or remediation milestones.

## Review Cycle
Reviewed quarterly by Security & Compliance Lead, Engineering Lead, and Infrastructure Lead.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Security & Compliance Lead | Initial risk assessment policy and populated audit risk register |
