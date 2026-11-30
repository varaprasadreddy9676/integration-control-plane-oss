---
id: POL-13
title: Vendor and Sub-Processor Management Policy
owner: Security & Compliance Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-30]
---

# Vendor and Sub-Processor Management Policy

## Purpose
Establish security, privacy, and contractual due-diligence rules for third-party infrastructure vendors, AI/LLM providers, and messaging/notification sub-processors connected to Integration Control Plane.

## Scope
Applies to operator-managed infrastructure vendors (hosting, backup storage, optional managed MongoDB/ClickHouse) and customer-configured downstream connectors (SMS, WhatsApp, email, push, Slack, AI endpoints) catalogued in `docs/compliance/records/subprocessors.md`.

## Owner
Security & Compliance Lead.

## Rules
1. **Register Maintenance (`CTRL-30`):** Every third-party processor category must be documented in `docs/compliance/records/subprocessors.md`, clearly distinguishing **Operator-Managed Sub-Processors** (under operator contract) from **Customer-Configured Destinations** (selected and contracted directly by the tenant controller).
2. **Pre-Onboarding Security & Privacy Review:** Before onboarding a new operator-managed sub-processor that handles Tier 1/Tier 2 data:
   - Verify encryption in transit (TLS 1.2+) and at rest.
   - Review independent security attestations (SOC 2 Type II, ISO/IEC 27001, or equivalent questionnaire).
   - Execute a Data Processing Agreement (DPA) with GDPR Art. 28 clauses and, where PHI is in scope, a Business Associate Agreement (BAA).
3. **Customer Notice Window:** For hosted/managed deployments, customers must receive advance notice (target 30 days) of new operator-managed sub-processors with an opportunity to object per DPA terms.
4. **Least-Privilege Integration Credentials:** Third-party API keys and SMTP/OAuth secrets configured by tenants must be stored encrypted at rest (`secrets-at-rest.js` / `gateway_secrets`) and scoped to the minimum permissions required.
5. **Annual Re-Assessment:** Operator-managed vendors and active open-source dependencies (`CTRL-18`) must be reviewed annually.

## Review Cycle
Reviewed quarterly and prior to adding any operator-managed sub-processor.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Security & Compliance Lead | Initial vendor and sub-processor management policy |
