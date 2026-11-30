# Business Associate Agreement (BAA) & Data Processing Addendum (DPA) Outline

> **Status:** Contractual template outline for legal counsel review. Execution is required before hosting or processing regulated PHI (HIPAA) or EU/UK/India personal data (GDPR / DPDP).
> **Related Controls:** `CTRL-28`, `CTRL-29`, `CTRL-30`, `CTRL-31`, `CTRL-32` (`docs/compliance/controls.yaml`), `POL-17`, `POL-18`.

---

## Part A — Data Processing Addendum (GDPR Art. 28 & India DPDP Act 2023)

1. **Roles & Subject Matter**
   - Customer acts as **Data Controller** (GDPR) / **Data Fiduciary** (DPDP); Platform Operator (where hosted/managed) acts as **Data Processor**.
   - Processing scope, duration, data categories, and subject categories are incorporated by reference from `docs/compliance/records/ropa.md`.
2. **Documented Instructions**
   - Processor processes personal data solely on documented instructions from Controller (configured integrations, transformations, and retention rules).
3. **Confidentiality & Personnel**
   - Personnel with administrative/support access are bound by confidentiality agreements, individual account attribution (`CTRL-01`), and audited access (`CTRL-07`, `CTRL-26`).
4. **Security of Processing (GDPR Art. 32 / DPDP Sec. 8(5))**
   - Reference technical controls honestly per `docs/compliance/controls.yaml` and `docs/compliance/records/shared-responsibility.md`.
   - Any open technical gaps required by Controller's risk profile (e.g., MFA compensating controls `CTRL-02`, payload redaction `CTRL-08`, TLS proxy `CTRL-09`, backup coverage `CTRL-14`, Node LTS runtime `CTRL-18`) must be explicitly allocated in Schedule A (Technical & Organizational Measures).
5. **Sub-Processors (GDPR Art. 28(2)-(4))**
   - General authorization referencing `docs/compliance/records/subprocessors.md` (Operator-Managed list only; Controller remains solely responsible for Customer-Configured downstream endpoints).
   - Advance written notice (e.g., 30 days) for new Operator-Managed sub-processors and right to object.
6. **Data Subject / Principal Rights (GDPR Art. 17/20 / DPDP Sec. 12)**
   - Processor provides reasonable assistance to fulfill access, portability, correction, and erasure requests within 30 calendar days (`POL-08`, noting current manual operator assistance for `CTRL-13`).
7. **Personal Data Breach Notification (GDPR Art. 33 / DPDP Sec. 8(6))**
   - Processor notifies Controller without undue delay (target: within 24–48 hours of confirmation) with known categories, scope, and mitigation steps (`POL-10`) to support Controller's 72-hour GDPR / DPDP deadlines.
8. **Cross-Border Transfers (GDPR Ch. V / DPDP Sec. 16)**
   - Incorporate EU Standard Contractual Clauses (Module 2/3) / UK IDTA where applicable and specify single-region hosting (`CTRL-32`).
9. **Deletion or Return at Termination**
   - Upon offboarding, delete or return customer data across MongoDB, ClickHouse, and backups within agreed window (e.g., 30–60 days) and provide written confirmation.

---

## Part B — HIPAA Business Associate Agreement (BAA) Outline (45 CFR 164.502(e) & 164.504(e))

1. **Permitted Uses & Disclosures of ePHI**
   - Business Associate may use/disclose ePHI only to perform integration routing, delivery, and troubleshooting services specified in the Master Agreement, applying Minimum Necessary (`164.502(b)`) and configured redaction (`CTRL-08`).
2. **Safeguards (`45 CFR 164.308, 164.310, 164.312`)**
   - Implement administrative, physical, and technical safeguards aligned with `POL-18` and remediate/compensate for all open HIPAA blockers in `docs/compliance/controls.yaml` prior to ingesting live ePHI.
3. **Subcontractors (`164.308(b)(2)`)**
   - Ensure any Operator-Managed subcontractor handling ePHI executes a written BAA with equivalent safeguards.
4. **Breach & Security Incident Reporting (`164.410`)**
   - Report any Breach of Unsecured PHI or confirmed Security Incident without unreasonable delay and within agreed BAA SLA (e.g., 48–72 hours, well inside the 60-calendar-day statutory maximum in `POL-10`).
5. **Individual Access, Amendment & Accounting of Disclosures**
   - Support Covered Entity requests within HIPAA statutory windows (`164.524`, `164.526`, `164.528`).
6. **HHS Availability & Termination**
   - Make internal practices/books/records relating to ePHI available to the Secretary of HHS upon request; return or destroy all ePHI (or extend BAA protections if destruction is infeasible) upon termination.
