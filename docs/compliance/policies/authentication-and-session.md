---
id: POL-03
title: Authentication and Session Management Policy
owner: Engineering Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-02, CTRL-03, CTRL-04]
---

# Authentication and Session Management Policy

## Purpose
Specify authentication strength, credential lifecycle, session lifetime, and revocation requirements for human users, administrators, and customer portal sessions.

## Scope
Applies to `backend/src/routes/auth.js`, `backend/src/routes/users.js`, `backend/src/routes/admin.js`, `backend/src/middleware/auth.js`, `backend/scripts/create-user.js`, and frontend token handling (`frontend/src/utils/auth-storage.ts`, `frontend/src/app/auth-context.tsx`).

## Owner
Engineering Lead.

## Rules
1. **Password Hashing (`CTRL-03`):** All user passwords must be hashed using `bcryptjs` (minimum 10 rounds) and never stored or logged in plaintext. Passwords must never be transmitted in query strings.
2. **Password Complexity & Lockout (`CTRL-03`):** Operational standard requires minimum 12-character passwords for privileged/regulated users and lockout after repeated failed attempts. Note: Current product code enforces only `>= 6` characters on `PUT /users/:id/password` and lacks automated account lockout; closing this engineering gap is tracked in `docs/compliance/controls.yaml`. Until remediated in code, administrators must provision >= 14-character unique passphrases.
3. **Multi-Factor Authentication (`CTRL-02`):** MFA (TOTP or WebAuthn) is required by policy for `SUPER_ADMIN`, `ADMIN`, and `ORG_ADMIN` accounts and regulated healthcare tenants. Current product code does not yet implement native MFA (`CTRL-02` status in `controls.yaml`); compensating controls (VPN/bastion/SSO reverse proxy with MFA in front of the console) must be applied in regulated deployments until native MFA ships.
4. **Session Lifetimes & Revocation (`CTRL-04`):** Interactive JWTs are capped at `12h` (`config.security.jwtExpiresIn`) and portal access tokens at `1h` (`portal.accessTokenTtl`). Deactivated users are blocked on subsequent requests once the `30s` `userStatusCache` expires. Known gaps (no server-side `/auth/logout` `tokenVersion` revocation, fail-open `isUserActive` on DB error, missing `tokenVersion` check on portal API calls, and `localStorage` token storage) are tracked in `controls.yaml`.
5. **Portal Isolation:** Production deployments using scoped portals must enable `PORTAL_SCOPED_ACCESS_ENABLED=true` and retire legacy `/auth/portal-session` query-token flows.

## Review Cycle
Reviewed quarterly and upon any change to authentication or session architecture.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Engineering Lead | Initial authentication and session management policy |
