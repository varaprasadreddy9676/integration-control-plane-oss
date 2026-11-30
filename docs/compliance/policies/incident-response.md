---
id: POL-10
title: Security Incident Response Policy and Runbook
owner: Security & Compliance Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-27, CTRL-28]
---

# Security Incident Response Policy and Runbook

## Purpose
Provide a structured process to detect, triage, contain, eradicate, recover from, and report security and data-privacy incidents—including statutory breach notification workflows for HIPAA, GDPR, and India DPDP Act 2023.

## Scope
Applies to all Integration Control Plane environments, infrastructure operators, engineering personnel, support staff, and customer-impacting security or data-disclosure events.

## Owner
Security & Compliance Lead (Incident Commander role assigned per incident).

## Rules

### 1. Severity Classification Matrix
| Severity | Definition & Examples | Initial Ack | Triage / Escalation | Status Cadence |
|---|---|---|---|---|
| **SEV-1 (Critical)** | Confirmed or high-confidence unauthorized access to PHI/PII or plaintext credentials, cross-tenant data leak, RCE, active compromise of `GATEWAY_SECRET_KEY`/`JWT_SECRET`, or ransomware/DB wipe. | <= 15 min | Immediate page to Security Lead, Engineering Lead, Founder/Executive | Every 1 hour |
| **SEV-2 (High)** | Privilege escalation bug exploitable by authenticated users, credential decryption failure affecting deliveries (`rca-abdm-credential-decryption-2026-11-23.md`), suspected brute-force anomaly, or single-tenant exposure without confirmed exfiltration. | <= 1 hour | Escalate to Security Lead & Engineering Lead within 2 hours | Every 4 hours |
| **SEV-3 (Medium)** | Misconfigured security header, non-exploited high CVE, isolated service degradation, or single failed-auth spike blocked by controls. | <= 4 hours | Log in incident tracker; assign remediation owner within 24 hours | Daily |
| **SEV-4 (Low)** | Informational security alert, minor policy deviation, or false-positive indicator. | <= 1 business day | Triage during normal engineering workflow | Weekly |

### 2. Statutory Breach Notification Timelines
When an incident involves confirmed or reasonably suspected unauthorized acquisition, access, use, or disclosure of regulated personal data or PHI:

| Regulation | Notification Recipient(s) | Mandatory Deadline | Notes & Product Hooks |
|---|---|---|---|
| **GDPR (Art. 33 & 34)** | Lead Supervisory Authority; affected Data Subjects (if high risk); Data Controller customers (without undue delay under Art. 33(2)) | **72 hours** from becoming aware (to authority); **without undue delay** to controller customers | Where acting as Data Processor, notify customer controllers immediately upon confirmation so they can meet their 72h window. Include DPO/contact, categories/approximate number of records, likely consequences, and mitigation steps. |
| **HIPAA Breach Notification Rule (45 CFR 164.400–414)** | Covered Entity (per BAA); HHS OCR & affected individuals (>=500 individuals requires media notice too) | **Without unreasonable delay and no later than 60 calendar days** from discovery (Business Associates notify Covered Entity per shorter BAA SLA, typically 24–72h) | Conduct four-factor risk assessment (nature/extent of PHI, unauthorized person, whether PHI was actually acquired/viewed, extent of mitigation). |
| **India DPDP Act 2023 (Sec. 8(6)) & CERT-In** | Data Protection Board of India, affected Data Principals, and CERT-In (per applicable cyber incident directions) | **Promptly / without delay** in prescribed form (note: CERT-In directions mandate **6 hours** for specified cyber incidents) | Provide nature of breach, timing, impacted data categories, remedial actions taken, and contact point. |

### 3. Six-Phase Response Procedure
1. **Preparation:** Maintain `GATEWAY_SECRET_KEY` / `.env` vault copies (`the documented release and recovery process`), `tools/compliance/evidence.js` snapshot capability, and this runbook. Note current gap (`CTRL-27` in `docs/compliance/controls.yaml`): automated real-time security alerts for `401/403` bursts, impersonation, and credential reveals are not yet implemented; operators must inspect `audit_logs` and server journals during triage.
2. **Detection & Analysis:** Capture UTC timeline, affected `orgId`(s), `requestId`s, and `audit_logs` export (`/api/v1/admin/audit/export`) before altering state.
3. **Containment:**
   - Compromised user/PAT: deactivate user (`isActive: false`) / revoke `api_keys` / revoke `portal_access_profiles` (note `30s` cache + existing JWT TTL caveats in `CTRL-04`; rotate `JWT_SECRET` for immediate global invalidation).
   - Compromised `GATEWAY_SECRET_KEY` or integration secret: rotate third-party credentials at partner, run `rotate-gateway-secret-key.js` with new key, restart service.
   - Bad deploy/decryption failure: use the documented release process and verify service health before restoring traffic.
4. **Eradication & Recovery:** Patch root cause in git, run regression tests (`security-route-matrix.test.js`, `security-hardening.test.js`), verify `auth-canary` / live 2xx traffic before closing.
5. **Notification:** Trigger legal/customer communications inside contractual BAA/DPA windows and statutory 72h / 60d / DPDP deadlines.
6. **Post-Incident Review:** Publish blameless RCA (following `docs/rca-abdm-credential-decryption-2026-11-23.md` format) within 5 business days and update `controls.yaml` / `risk-assessment.md`.

### 4. Tabletop Exercise Template
Run at least semi-annually and archive completed forms in the security records folder:

```markdown
# Tabletop Exercise Record
- **Date (UTC):** YYYY-MM-DD
- **Facilitator:** [Name]
- **Participants:** [Security Lead, Engineering Lead, Infra Lead, Support/Legal]
- **Scenario Selected:** (e.g., S1: Suspected ORG_ADMIN credential compromise + cross-tenant query attempt; S2: Broken credential decryption or leaked webhook secret; S3: Ransomware / MongoDB corruption requiring restore)
- **Timeline Walkthrough:**
  - T+0m Detection source:
  - T+15m Severity assigned & Incident Commander named:
  - T+30m Containment actions (token/key/firewall):
  - T+60m Forensic evidence preserved (audit_logs export, journal, git sha):
  - T+2h Customer / BAA / GDPR 72h / HIPAA 60d / DPDP notification decision:
- **Gaps Observed:** [Link to CTRL-XX or new remediation ticket]
- **Action Items & Owners:** [Action | Owner | Due Date]
```

## Review Cycle
Reviewed quarterly and after every SEV-1/SEV-2 incident or tabletop exercise.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Security & Compliance Lead | Initial incident response policy, breach SLAs, and tabletop template |
