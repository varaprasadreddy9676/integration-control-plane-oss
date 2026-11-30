# Customer Security Questionnaire Pre-Fill (SIG-Lite / CAIQ-Lite Style)

> **Usage Note:** All answers below reflect the verified state of the codebase in `docs/compliance/controls.yaml` as of `2026-11-29`. Never edit answers to claim accreditation or overstate `missing`/`partial` controls. Every answer cites its authoritative `CTRL-XX` ID; verify live status in `docs/compliance/controls.yaml` before sending to a customer.

---

## 1. Governance, Risk & Compliance

| ID | Question | Honest Pre-Filled Answer | Control Ref |
|---|---|---|---|
| **Q-01** | Do you have an external SOC 2, ISO 27001, or HIPAA compliance attestation? | **No.** We maintain a readiness program, policies, risk register, and automated evidence collection tooling designed to support customer evaluations against HIPAA, SOC 2, ISO 27001, GDPR, DPDP, and OWASP ASVS L2, but we do **not** hold formal accreditation or third-party attestation today. | `docs/compliance/TRUST.md` |
| **Q-02** | Do you maintain documented Information Security, Risk Assessment, and Incident Response policies? | **Yes.** Documented under `docs/compliance/policies/` with quarterly review cycles, a populated risk register (`POL-14`), severity matrix, statutory breach timelines (HIPAA 60d, GDPR 72h, DPDP), and tabletop exercise template (`POL-10`). Semi-annual tabletop drills are an ongoing organizational process. | `CTRL-28`, `POL-01`, `POL-10`, `POL-14` |
| **Q-03** | Do you maintain a GDPR Art. 30 RoPA and Sub-Processor Register? | **Yes (template & inventory maintained).** See `docs/compliance/records/ropa.md` and `docs/compliance/records/subprocessors.md`, distinguishing customer-configured downstream connectors (MSG91, Meta WhatsApp, Qikchat, SMTP, FCM, Slack) from operator-managed hosting/backup services. | `CTRL-29`, `CTRL-30` |

## 2. Identity, Authentication & Access Control

| ID | Question | Honest Pre-Filled Answer | Control Ref |
|---|---|---|---|
| **Q-04** | Does the application enforce Multi-Factor Authentication (MFA)? | **Not natively yet.** Interactive logins currently issue JWTs after `bcrypt` password verification (`CTRL-02` is `missing` in `controls.yaml`). Compensating network/IdP/VPN MFA is required in front of administrative consoles for regulated deployments until native TOTP/WebAuthn ships. | `CTRL-02` |
| **Q-05** | What password complexity, hashing, and lockout controls are enforced? | Passwords are hashed with `bcryptjs` (10 rounds). However, password length/complexity validation is minimal (`>= 6` on password change, no length check on user creation) and per-account lockout/login throttling is not yet implemented (`CTRL-03` is `missing`). | `CTRL-03` |
| **Q-06** | How are user sessions managed and revoked? | User JWTs have a 12-hour TTL (portal access 1h / refresh 7d) and deactivated users are blocked within a 30s cache TTL (failing open on DB errors). Server-side `/auth/logout` `tokenVersion` revocation, idle timeout, and `httpOnly` cookie storage are not yet implemented (`localStorage` is used in the frontend; `CTRL-04` is `missing`). | `CTRL-04` |
| **Q-07** | How are RBAC and multi-tenant isolation enforced? | 22 core Express routers enforce centralized `authorizeRouter` permission checks backed by `security-route-matrix.test.js`; `ORG_ADMIN` privilege escalation on user creation/permissions and `?includeSensitive=true` exports are blocked. Multi-tenant `orgId` scoping is enforced across middleware, cleanup jobs, event imports, secrets, and portal tag scopes. Remaining gaps include unwired `rbac/features.js` custom overrides and shared underlying database collections (`CTRL-05`, `CTRL-06`). | `CTRL-05`, `CTRL-06` |

## 3. Cryptography, Secrets & Data Protection

| ID | Question | Honest Pre-Filled Answer | Control Ref |
|---|---|---|---|
| **Q-08** | How are secrets and credentials encrypted at rest? | Stored integration credentials, revisions, `gateway_secrets`, `alert_channels`, and `credential_placeholders` are encrypted at the application layer with `AES-256-GCM` (`secrets-at-rest.js` / `secret-crypto.js`). Production fails closed on startup if `GATEWAY_SECRET_KEY` (64 hex chars) or `JWT_SECRET` (>= 32 bytes) is missing/weak. Event/PHI payloads in MongoDB/ClickHouse and a few secondary config fields (SMTP/DB/Kafka passwords, `signingSecret`) rely on host/volume encryption (`CTRL-10` is `partial`). | `CTRL-10`, `CTRL-11`, `CTRL-16` |
| **Q-09** | Is traffic encrypted in transit (TLS 1.2+)? | HL7 MLLP defaults to TLS 1.2+ with certificate validation (`tls-options.js`). HTTP/HTTPS ingress relies on an external reverse proxy/ALB (Express and Nginx listen on HTTP internally; `enforceHttps` defaults `false`), and internal Docker/DB links do not require TLS by default (`CTRL-09` is `missing`). | `CTRL-09` |
| **Q-10** | How is PHI/PII minimized or masked in logs? | Stage HTTP records mask credentials (`stages/mask.js`) and support org/integration field-level redaction (`stages/redaction.js`), which also applies before writing `execution_logs` and `delivery_attempts` when configured. However, redaction policies default to empty (opt-in) and secondary collections/stdout logs still capture unmasked payloads (`CTRL-08` is `partial`). | `CTRL-08` |
| **Q-11** | Are secrets prevented from leaking in code, APIs, and exports? | The repository includes secret-redaction tooling and a leak-audit command. These checks do not establish the state of deployment environments or historical revisions; review those separately before making an assurance statement (`CTRL-17` is `partial`). | `CTRL-17` |

## 4. Data Retention, Privacy & Backups

| ID | Question | Honest Pre-Filled Answer | Control Ref |
|---|---|---|---|
| **Q-12** | Are configurable per-tenant retention schedules and automated deletion supported? | **Not yet.** Secondary collections (`delivery_attempts` 90d, `stage_*` 30d, `processed_events` 6h) and ClickHouse (30d column / 13mo row) have global TTLs, but `execution_logs` and `event_audit` drop TTL indexes in `mongodb.js`, `cleanupOldData()` is a no-op, and per-org retention settings do not exist (`CTRL-12` is `missing`). | `CTRL-12` |
| **Q-13** | Can data-subject erasure (GDPR Art. 17 / DPDP Sec. 12) and portability (Art. 20) requests be executed? | Org-level log/event exports exist, but there is no automated data-subject erasure or portability API across MongoDB and ClickHouse, and the ClickHouse shipper ignores MongoDB deletes (`CTRL-13` is `missing`). Requests currently require manual operator execution. | `CTRL-13` |
| **Q-14** | Are encrypted backups and tested disaster recovery restores in place? | **Not automated yet.** A design record (`docs/design/deployment-and-data-protection.md`) exists, Automated backup and tested restore workflows are not implemented. Automated `backup.sh`/`restore.sh` and weekly scratch restore verification are not yet implemented (`CTRL-14` is `missing`). | `CTRL-14` |
| **Q-15** | Does the platform enforce consent/purpose checks or regional data residency pinning? | **No.** `CONSENT_RECEIVED` is only an example schema and `organizations.region` is descriptive metadata only (`CTRL-31`, `CTRL-32` are `missing`). Regional isolation is achieved by deploying dedicated single-region instances. | `CTRL-31`, `CTRL-32` |

## 5. Application Security, Vulnerability Management & Operations

| ID | Question | Honest Pre-Filled Answer | Control Ref |
|---|---|---|---|
| **Q-16** | How are CORS, security headers, SSRF, and script execution protected? | Express enforces a strict CORS origin allowlist (`CTRL-25`, `met`), sets API security headers, and Nginx applies headers across all location blocks (with `CSP-Report-Only`; `CTRL-24`, `partial`). `condition-evaluator.js` uses a safe non-executing parser instead of `new Function()`, and `docker-compose.yml` isolates stage scripts in a network-none read-only `stage-runner` sidecar (`CTRL-21`, `partial`). Pipeline HTTP uses DNS-resolving, IP-pinning SSRF checks (`CTRL-22`, `partial`). | `CTRL-21`, `CTRL-22`, `CTRL-24`, `CTRL-25` |
| **Q-17** | How do you manage dependency vulnerabilities and EOL runtimes? | CI runs `npm audit --omit=dev` and blocks high/critical production dependency findings. Backend and frontend image scanning and SBOM generation remain open gaps (`CTRL-18` is `partial`). | `CTRL-18` |
| **Q-18** | Do you have real-time security alerting and tamper-evident audit trails? | Operational watchers alert on delivery/DLQ/source failures and an on-demand `auth-canary` probes credential health, but automated real-time security alerts (`401/403` bursts, impersonation, credential reveals) and cryptographic `audit_logs` chaining are not yet implemented (`CTRL-07` is `partial`, `CTRL-27` is `missing`). | `CTRL-07`, `CTRL-27` |
