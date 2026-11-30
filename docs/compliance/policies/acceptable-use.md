---
id: POL-16
title: Acceptable Use Policy
owner: Security & Compliance Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-01, CTRL-05, CTRL-17, CTRL-26]
---

# Acceptable Use Policy

## Purpose
Define permitted and prohibited behaviors for administrators, engineers, operators, and tenant users accessing Integration Control Plane consoles, APIs, scripts, and infrastructure.

## Scope
Applies to all employees, contractors, administrators, and customer operators provisioned with interactive accounts, `api_keys`, `API_KEY`, or SSH/server access.

## Owner
Security & Compliance Lead.

## Rules
1. **Individual Accountability (`CTRL-01`):** Personnel must use individually issued accounts and personal access tokens (`icp_pat_*`), never sharing interactive passwords or embedding personal credentials in shared scripts.
2. **Least Privilege & Impersonation (`CTRL-05`, `CTRL-26`):** `SUPER_ADMIN` impersonation (`POST /api/v1/auth/impersonate`) and credential reveal ("Reveal credentials") may only be used for authorized support troubleshooting with documented ticket/customer approval.
3. **Sensitive Data & Service Operations:**
   - Never copy sensitive runtime data into source control or unapproved workstations; use the approved release process for code changes.
   - Never extract or download live patient/customer PHI to personal workstations, unencrypted drives, or version control.
   - Never relabel failed delivery rows as `SUCCESS` without explicit owner authorization and original error archival.
   - Do not send repository or operational data to external services without authorization.
4. **Prohibited Actions:** Unauthorized cross-tenant probing, disabling `installEncryptionAtRest`, bypassing `stage-runner` isolation, running unapproved `SCRIPT_JOB` commands against host secrets, or committing `.env`/dump files to git (`CTRL-17`) are strictly prohibited.

## Review Cycle
Reviewed quarterly and during personnel onboarding/offboarding.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Security & Compliance Lead | Initial acceptable use policy |
