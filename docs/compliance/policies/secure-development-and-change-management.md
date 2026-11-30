---
id: POL-12
title: Secure Development and Change Management Policy
owner: Engineering Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-19, CTRL-21, CTRL-23, CTRL-34]
---

# Secure Development and Change Management Policy

## Purpose
Ensure code, configuration, and infrastructure changes are reviewed, tested, safely deployed, and auditable, while defending against injection, unsafe code execution, and error-detail leakage.

## Scope
Applies to all changes to `backend/`, `frontend/`, `tools/`, `scripts/`, compose manifests, CI/CD workflows, and runtime integration/job configurations.

## Owner
Engineering Lead.

## Rules
1. **Pull Requests & Peer Review (`CTRL-19`, `CTRL-34`):** All changes to protected branches must undergo PR review (`.github/CODEOWNERS`, `.github/PULL_REQUEST_TEMPLATE.md`) and pass CI (`backend-tests`, `frontend-tests`, `backend-lint`, `frontend-lint`, `leak-audit`).
2. **Deployment Discipline (`CTRL-34`):**
   - Never edit or copy files ad hoc on production servers (use reviewed release artifacts). Deployments should use reviewed immutable container builds.
   - Unreviewed source changes must not enter release artifacts; build and test controls are tracked in `docs/compliance/controls.yaml`.
3. **Configuration Revision History (`CTRL-34`):** Integration configuration changes must capture snapshots in `integration_revisions` (`backend/src/data/integration-revisions.js`) and record before/after diffs in `audit_logs`.
4. **Safe Evaluation & Input Validation (`CTRL-21`):**
   - Dynamic `eval`/`new Function` in the main Node process is prohibited (`condition-evaluator.js` uses a strict non-executing parser).
   - User-authored pipeline scripts must run in the isolated `stage-runner` sidecar (`STAGE_ISOLATION=sidecar`, `network_mode: none`, `read_only: true`). Retiring `utils/secure-vm.js`, isolating `node-script-runner.js`, enforcing schema validation, and hardening SQL identifiers are tracked in `controls.yaml`.
5. **Production Error Handling (`CTRL-23`):** Stack traces and file paths must never be returned outside `DEBUG_ENVIRONMENTS`. Removing raw `err.message` exposure in 500 error responses is tracked in `controls.yaml`.

## Review Cycle
Reviewed quarterly and after any deployment-related incident.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Engineering Lead | Initial secure development and change management policy |
