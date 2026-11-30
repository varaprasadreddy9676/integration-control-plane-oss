---
id: POL-17
title: Privacy Policy and GDPR / India DPDP Governance
owner: Data Protection Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-08, CTRL-12, CTRL-13, CTRL-29, CTRL-31, CTRL-32]
---

# Privacy Policy and GDPR / India DPDP Governance

## Purpose
Establish data-protection principles and operational procedures designed to support customer obligations under the EU/UK General Data Protection Regulation (GDPR) and India's Digital Personal Data Protection Act, 2023 (DPDP Act).

## Scope
Applies to all personal data (including health/clinical identifiers, contact details, and user/operator account records) processed by Integration Control Plane when operated as a Data Processor / Data Fiduciary service.

## Owner
Data Protection Lead.

## Rules
1. **Lawful Basis, Notice & Consent (`CTRL-31`):**
   - Customers (Data Controllers / Data Fiduciaries) are responsible for establishing lawful basis (GDPR Art. 6/9) or valid notice and consent (DPDP Sec. 4–6) prior to emitting events to the gateway.
   - Current product gap: `CONSENT_RECEIVED` exists only as a sample event schema; the platform does not yet enforce a native consent ledger or automated withdrawal suppression (`CTRL-31` in `docs/compliance/controls.yaml`). Tenants requiring consent-gated dispatch must enforce suppression upstream or via explicit integration stage checks until native consent enforcement ships.
2. **Data Minimization (`CTRL-08`):** Regulated tenants must enable field-level payload redaction (`ui_config.redaction` / integration `redaction`) and `INBOUND_MINIMAL_LOGGING` where payload retention is not operationally required.
3. **Records of Processing Activities (`CTRL-29`):** Processing purposes, data categories, recipients, and storage locations are documented in `docs/compliance/records/ropa.md` (GDPR Art. 30) and `docs/compliance/records/subprocessors.md` (GDPR Art. 28).
4. **Data Subject / Data Principal Rights (`CTRL-12`, `CTRL-13`):**
   - Requests for access, portability (GDPR Art. 20), correction, and erasure (GDPR Art. 17 / DPDP Sec. 12) must be routed to `founder@icplane.com` (or tenant administrator) and fulfilled within 30 days.
   - Because automated subject erasure and per-org retention TTLs are currently `missing` in product code (`controls.yaml`), fulfillment requires operator-assisted queries and deletion across MongoDB and ClickHouse per `POL-08`.
5. **Cross-Border Transfers & Residency (`CTRL-32`):** `organizations.region` is currently descriptive metadata only; the software does not enforce multi-region storage pinning (`CTRL-32`). Customers requiring in-region residency (GDPR Ch. V / DPDP Sec. 16) must deploy dedicated single-region instances and execute Standard Contractual Clauses (SCCs) where cross-border access occurs.
6. **Breach Notification (`POL-10`):** Processor notifications to controller customers occur without undue delay to support GDPR 72-hour and DPDP Board/Principal reporting duties.

## Review Cycle
Reviewed quarterly and upon regulatory or data-flow changes.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Data Protection Lead | Initial GDPR / DPDP privacy governance policy |
