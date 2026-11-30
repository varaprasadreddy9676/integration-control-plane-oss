# Integration Control Plane — Compliance Readiness Pack

This directory contains the compliance readiness pack, policies, governance records, and evidence-generation contract designed to support **HIPAA**, **SOC 2**, **ISO/IEC 27001**, **GDPR**, **India DPDP Act 2023**, and **OWASP ASVS v4.0 Level 2** evaluations.

> **Truthfulness & Claims Policy:** We are **readiness-ready, NOT formally accredited or attested**. Never describe Integration Control Plane as holding accreditation or full compliance in policies, questionnaires, or trust pages. Always state exact control status (`met`, `partial`, `missing`, `org-process`) and known gaps honestly.

---

## 1. How This Pack Works

```
docs/compliance/controls.yaml   <── Single machine-readable source of truth (CTRL-01 .. CTRL-35)
   ├── policies/                <── 18 governance & technical policies (YAML front matter -> CTRL-XX)
   ├── records/                 <── RoPA (Art. 30), Sub-Processors, BAA/DPA outline, Questionnaire, Shared Responsibility
   └── TRUST.md                 <── Public-facing honest security & readiness summary

tools/compliance/
   ├── check.js                 <── Validates schema, file paths, policy front matter, zero prohibited claims, zero drift
   ├── evidence.js              <── Generates timestamped, SHA-256-manifested auditor evidence bundles
   └── test/*.test.js           <── node:test verification suite for check.js, evidence.js, and YAML parser
```

### Single Source of Truth Rule
Control statuses change as engineering branches close gaps. **Do not duplicate control status strings across prose documents.**
1. `docs/compliance/controls.yaml` is the **only** authoritative record of each control's `status`, `summary`, `gaps`, `evidence.files`, and `evidence.tests`.
2. Policies and records reference controls by ID (`CTRL-XX`).
3. `tools/compliance/check.js` fails non-zero if any policy references an unknown control ID, if any `CTRL-XX` status marker in markdown drifts from `controls.yaml`, if any referenced repo path is missing, or if prohibited accreditation/compliance claims appear.

---

## 2. Refreshing an Auditor Evidence Bundle

Run the zero-dependency evidence collector:

```bash
node tools/compliance/evidence.js --out /tmp/icp-evidence-bundle
```

Optional flags:
- `--tests <path/to/jest-results.json>` — Attach a Jest `--json` run summary to `test-inventory.json`.
- `--live --url http://127.0.0.1:3545 --env-file /path/to/secure.env` — Pull read-only, redacted live snapshots (`/health`, user role counts without emails/hashes, role matrix, and redacted `audit_logs` sample without IPs/payloads/PHI). Strictly enforces `localhost` / `127.0.0.1` and refuses to read the repository `.env` file.
- `--skip-npm-audit` — Skip `npm audit --omit=dev` when running offline.

Each bundle includes:
- `controls.md` & `controls.csv` (rendered from `controls.yaml`, with every evidence path verified on disk)
- `git-info.json` (commit SHA, branch, dirty count)
- `dependency-audit.json` (`npm audit --omit=dev --json` for `backend/` and `frontend/`)
- `sbom-lite.json` (lockfile dependency list with versions and licenses)
- `routes-authz.json` & `routes-authz.md` (Express router permissions parsed from `route-authorization.js` and route files)
- `test-inventory.json` (test file & case inventory + optional Jest results summary)
- `config-baseline.json` (`docker-compose*.yml` services/ports/healthchecks + `frontend/nginx.conf` headers)
- `docs-index.json` (SHA-256 inventory of compliance & security documentation)
- `manifest.json` (SHA-256 and byte sizes of every file in the bundle)
- `README.md` (auditor guide)

---

## 3. Updating Control Statuses Safely

When a parallel branch or remediation PR lands:
1. Verify the implementation and tests directly in the checkout.
2. Update the matching `CTRL-XX` entry in `docs/compliance/controls.yaml` (`status`, `summary`, `gaps`, `evidence.files`, `evidence.tests`).
3. Run validation and unit tests:
   ```bash
   node tools/compliance/check.js
   node --test tools/compliance/test/*.test.js
   ```
4. Regenerate an evidence bundle (`node tools/compliance/evidence.js --out /tmp/icp-evidence-sample`) and confirm `missingEvidencePaths` is empty in `manifest.json`.
5. Review affected records (`TRUST.md`, `records/security-questionnaire.md`, `policies/risk-assessment.md`) if narrative examples need updating.

---

## 4. What We Can Truthfully Claim Today

- **We CAN claim:**
  - Strict CORS origin allowlisting is implemented and tested (`CTRL-25`).
  - Core routers (`22` routers) enforce centralized `authorizeRouter` RBAC, `ORG_ADMIN` privilege escalation on user/permission creation is blocked, and tenant `orgId` scoping guards core routes, cleanup jobs, event imports, and portal tags (`CTRL-05`, `CTRL-06`).
  - Stored integration/gateway/alert/placeholder credentials are encrypted at rest with `AES-256-GCM`, and production startup fails closed without valid `GATEWAY_SECRET_KEY` and `JWT_SECRET` (`CTRL-10`, `CTRL-11`, `CTRL-16`).
  - Condition evaluation uses a safe non-executing parser (`CTRL-21`), stage scripts isolate in a `network_mode: none` `stage-runner` sidecar in `docker-compose.yml`, and pipeline HTTP enforces DNS-resolving SSRF checks (`CTRL-22`).
  - Configurable field-level redaction (`stages/redaction.js`) scrubs configured payload paths before storing `execution_logs` and `delivery_attempts`, and redacted logs cannot be replayed (`CTRL-08`).
  - Documented policies, risk register, GDPR Art. 30 RoPA template, sub-processor register, BAA/DPA outline, and automated evidence tooling exist and are validated in CI/CLI.
- **We CANNOT claim today:**
  - Formal accreditation or third-party attestation for HIPAA, SOC 2, ISO 27001, GDPR, or DPDP.
  - Native MFA (`CTRL-02`), strong password/lockout policy (`CTRL-03`), server-side session revocation / `httpOnly` cookie storage (`CTRL-04`), default TLS on app/DB links (`CTRL-09`), per-org automated PHI retention (`CTRL-12`), automated subject erasure (`CTRL-13`), automated encrypted backups/restore drills (`CTRL-14`), Node LTS production runtime without high CVEs (`CTRL-18`), or automated real-time breach alerting (`CTRL-27`).
