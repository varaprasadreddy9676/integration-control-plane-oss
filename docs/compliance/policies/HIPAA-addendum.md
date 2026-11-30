---
id: POL-18
title: HIPAA Security and Privacy Addendum
owner: Security & Compliance Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-02, CTRL-04, CTRL-05, CTRL-07, CTRL-08, CTRL-09, CTRL-10, CTRL-14, CTRL-28, CTRL-30]
---

# HIPAA Security and Privacy Addendum

## Purpose
Define technical, administrative, and contractual obligations under the HIPAA Security Rule (`45 CFR Part 164 Subpart C`) and Breach Notification Rule (`45 CFR 164.400–414`), distinguishing what Integration Control Plane supports today, open software blockers, and mandatory Covered Entity responsibilities.

## Scope
Applies whenever Integration Control Plane processes, transmits, or stores Electronic Protected Health Information (ePHI) on behalf of a HIPAA Covered Entity or upstream Business Associate.

## Owner
Security & Compliance Lead.

## Rules
1. **Honest Readiness Disclosure:** Integration Control Plane is **not** ready for unattended HIPAA production hosting without addressing open `missing` and `partial` controls in `docs/compliance/controls.yaml` (notably `CTRL-02` MFA, `CTRL-03` password/lockout, `CTRL-04` session revocation/idle timeout, `CTRL-09` default internal/ingress TLS, `CTRL-12` primary PHI TTLs, `CTRL-14` verified encrypted backups, `CTRL-18` dependency and image vulnerability management, and `CTRL-27` security breach alerting).
2. **Business Associate Agreement (BAA) Obligations:**
   - Before any ePHI enters a hosted/managed environment, an executed BAA (`docs/compliance/records/baa-dpa-outline.md`) must be in place with the Covered Entity and every downstream operator-managed sub-processor touching ePHI (`CTRL-30`).
   - Business Associate must notify the Covered Entity of any Security Incident or Breach of Unsecured PHI without unreasonable delay and within the shorter contractual BAA SLA (well inside the 60-calendar-day statutory outer limit under `45 CFR 164.410`, see `POL-10`).
3. **Mandatory Covered Entity Responsibilities:**
   - **Risk Analysis (`164.308(a)(1)(ii)(A)`):** Covered Entity must include Integration Control Plane data flows (`docs/compliance/records/ropa.md`) in its organization-wide HIPAA Security Risk Analysis.
   - **Workforce Access & MFA Compensating Controls (`CTRL-02`, `CTRL-05`):** Covered Entity must assign least-privilege roles (`VIEWER`, `ORG_USER`, `ORG_ADMIN`), review access quarterly, disable terminated staff immediately, and enforce network/VPN/IdP MFA in front of the console until native MFA ships.
   - **Minimum Necessary & Redaction Configuration (`164.502(b)`, `CTRL-08`):** Covered Entity must configure `ui_config.redaction` (patient name, MRN, phone, DOB, clinical identifiers) on all integrations and avoid transmitting unnecessary PHI in URL query strings or script logs.
   - **Downstream Endpoint & Provider BAAs (`CTRL-30`):** Covered Entity is solely responsible for executing BAAs with its own configured downstream targets (EHRs, WhatsApp/SMS/email gateways, SFTP/webhooks).
   - **Self-Hosted Infrastructure (`docs/compliance/records/shared-responsibility.md`):** Where self-hosted by the Covered Entity, the Covered Entity is responsible for OS patching, Node 20+ container runtime, TLS reverse proxy (`CTRL-09`), disk/DB encryption (`CTRL-10`), `GATEWAY_SECRET_KEY` escrow (`CTRL-11`), and tested encrypted backups (`CTRL-14`).

## Review Cycle
Reviewed quarterly and prior to executing any new customer BAA.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Security & Compliance Lead | Initial HIPAA addendum covering BAA and Covered Entity obligations |
