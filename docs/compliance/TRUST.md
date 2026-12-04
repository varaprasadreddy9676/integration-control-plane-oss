# Trust & Security Overview (Public Draft)

> **Important Notice:** Integration Control Plane maintains an active security and compliance readiness program designed to support customer evaluations against **HIPAA**, **SOC 2**, **ISO/IEC 27001**, **GDPR**, **India DPDP Act 2023**, and **OWASP ASVS v4.0 Level 2**. We do **not** claim formal accreditation, third-party attestation, or regulatory sign-off. Every control status below is tracked transparently in `docs/compliance/controls.yaml`.

---

## What Is Implemented Today

### 1. Access Control & Multi-Tenant Boundaries
- **Centralized Router Authorization (`CTRL-05`):** 22 core Express routers enforce permission checks via `authorizeRouter`, backed by an automated route-matrix test (`security-route-matrix.test.js`). `ORG_ADMIN` privilege escalation on user creation/permissions and `?includeSensitive=true` credential exports are blocked.
- **Tenant (`orgId`) Scoping (`CTRL-06`):** API middleware rejects cross-org `?orgId=` requests, `tenantId` overrides, and duplicate `orgId` array parameters; cleanup jobs, event imports, gateway secrets, and portal tag scopes enforce organization boundaries.
- **Personal Access Tokens & Scoped Portals (`CTRL-01`):** Scoped PATs (`icp_pat_*`) hash tokens with SHA-256 and support revocation; shared static `API_KEY` defaults to disabled and supports `API_KEY_ORG_IDS` restriction.
- **Optional OIDC SSO (`CTRL-02`):** A server-side authorization-code flow with PKCE, `state`, `nonce`, provider discovery, and ID-token verification is available when configured. It only signs in active, already-provisioned users; domain allowlisting is optional. Native MFA is not implemented. An administrator can require MFA through the identity provider's policy, but this application does not enforce or verify the MFA method.

### 2. Application & Network Hardening
- **Strict CORS Allowlist (`CTRL-25`):** Credentialed API requests are restricted to configured `FRONTEND_URL` and `CORS_ALLOWED_ORIGINS` origins.
- **Security Headers (`CTRL-24`):** Backend API responses set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, API `Content-Security-Policy`, and conditional HSTS; frontend Nginx applies headers across all location blocks (with `CSP-Report-Only` and `/portal/launch` framing scoped separately).
- **Safe Expression Evaluation & Isolated Stage Execution (`CTRL-21`):** Condition evaluation uses a strict non-executing parser (no `eval`/`new Function`), and the Docker Compose stack runs pipeline stage scripts inside a `network_mode: none`, `read_only: true` `stage-runner` sidecar.
- **Pipeline SSRF Protection (`CTRL-22`):** Stage HTTP calls and URL checks resolve DNS, block private/loopback/link-local/metadata IPs, pin sockets, and re-validate redirects.

### 3. Cryptography, Secrets & Redaction
- **Encrypted Stored Credentials (`CTRL-10`, `CTRL-11`, `CTRL-16`):** Stored integration credentials, revisions, `gateway_secrets`, `alert_channels`, and `credential_placeholders` are encrypted at rest with `AES-256-GCM`. Production startup fails closed unless valid `GATEWAY_SECRET_KEY` (64 hex chars) and `JWT_SECRET` (>= 32 bytes, non-default) are provided.
- **Secret Anti-Leakage (`CTRL-17`):** Production database dumps are excluded from source control, `{{env.*}}` expansion is replaced by org-scoped `{{secret.*}}`, ClickHouse credentials travel in headers rather than URLs, and CI runs `tools/leak-audit/audit.mjs`.
- **Configurable Payload Redaction (`CTRL-08`):** Stage HTTP recording masks credentials, and org/integration redaction policies (`stages/redaction.js`) scrub configured payload paths/keys before storing `execution_logs` and `delivery_attempts` (with replay blocked for redacted logs).
- **HL7 MLLP TLS & Webhook Integrity (`CTRL-09`, `CTRL-15`):** HL7 MLLP defaults to TLS 1.2+ with certificate validation; outbound webhooks support HMAC-SHA256 signing with a 300-second replay window.

### 4. Governance & Vulnerability Disclosure
- **Policies, RoPA & Sub-Processors (`CTRL-28`, `CTRL-29`, `CTRL-30`):** Security policies, incident response timelines (HIPAA 60d, GDPR 72h, DPDP), risk register, GDPR Art. 30 RoPA template, and sub-processor register are maintained under `docs/compliance/`.
- **Private Vulnerability Reporting (`CTRL-35`):** Security reports to `founder@icplane.com` follow documented SLAs in `SECURITY.md` (24h acknowledgement, 72h triage, 30d critical target fix).

---

## Known Gaps & Active Roadmap (Truthful Disclosure)

Customers evaluating Integration Control Plane for regulated workloads should review `docs/compliance/controls.yaml` and `docs/compliance/records/shared-responsibility.md`. As of this checkout, the following capabilities are **incomplete or absent** in product software:

1. **Authentication & Sessions (`CTRL-02`, `CTRL-03`, `CTRL-04`):** Native MFA/2FA, strong password/lockout enforcement, server-side JWT revocation (`/auth/logout` / `tokenVersion`), idle timeout, and `httpOnly` cookie token storage are not yet implemented. OIDC SSO is optional and does not replace those missing controls; identity-provider MFA policies remain administrator-managed.
2. **Encryption in Transit Defaults (`CTRL-09`):** HTTP ingress relies on an external TLS-terminating proxy/ALB (`enforceHttps` defaults `false`), and internal Docker/database connections do not require TLS by default.
3. **Primary PHI Retention, Erasure & Backups (`CTRL-12`, `CTRL-13`, `CTRL-14`):** `execution_logs` and `event_audit` do not enforce per-org automated TTLs, automated data-subject erasure/portability across MongoDB and ClickHouse is absent, and automated backup and tested restore workflows remain unimplemented.
4. **Runtime & Dependencies (`CTRL-18`):** Production runs in Node 26 containers and CI blocks high/critical production dependency advisories. Image scanning and SBOM generation remain open gaps.
5. **Security Alerting, Audit Chaining & Privacy Controls (`CTRL-07`, `CTRL-27`, `CTRL-31`, `CTRL-32`):** Automated real-time breach alerting, cryptographic chaining on `audit_logs`, native consent-withdrawal enforcement, and multi-region residency routing are not yet implemented.

---

## Contact

- **Security & Privacy Inquiries:** `founder@icplane.com`
- **Evidence Pack Requests:** Refer to `docs/compliance/README.md` for generating a signed-off evidence bundle from this repository.
