---
id: POL-01
title: Information Security Policy
owner: Security & Compliance Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-16, CTRL-20, CTRL-22, CTRL-24, CTRL-25]
---

# Information Security Policy

## Purpose
Establish the overarching security governance framework for the Integration Control Plane (Integration Gateway) to protect confidentiality, integrity, and availability of customer event payloads, integration credentials, and operational telemetry. This policy is designed to support alignment with HIPAA Security Rule, SOC 2 Trust Services Criteria, ISO/IEC 27001:2022, GDPR, India DPDP Act 2023, and OWASP ASVS v4.0 Level 2.

## Scope
Applies to all source code, container packaging, runtime environments (backend API, workers, stage-runner sidecar, frontend console), databases (MongoDB, optional ClickHouse, external MySQL event sources), administrative personnel, and deployment operators.

## Owner
Security & Compliance Lead (with technical execution by Engineering Lead and Infrastructure Lead).

## Rules
1. **Fail-Closed Production Startup (`CTRL-16`):** Production deployments (`NODE_ENV=production`) must validate `JWT_SECRET` (>= 32 bytes, non-default), `GATEWAY_SECRET_KEY` (64 hex characters), `FRONTEND_URL`, and authenticated `MONGODB_URI` (when `MONGODB_AUTH_REQUIRED=true`) via `backend/src/config.js` (`validateProductionSecrets`) before opening HTTP listeners.
2. **Origin & Header Hardening (`CTRL-24`, `CTRL-25`):** Express CORS must restrict credentialed requests to the explicit `FRONTEND_URL` and `CORS_ALLOWED_ORIGINS` allowlist. Backend security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, API `Content-Security-Policy`, and conditional HSTS) and Nginx security headers across all `location` blocks must remain enabled. Transitioning Nginx `Content-Security-Policy-Report-Only` to enforcing mode and scoping `/portal/launch` frame ancestors remain tracked in `docs/compliance/controls.yaml`.
3. **Network & SSRF Boundaries (`CTRL-22`):** Outbound HTTP integrations and pipeline stages must route through `backend/src/stages/http/client.js` and `destination-policy.js` (DNS resolution, private/loopback/link-local/metadata IP blocking, socket pinning, redirect validation). Legacy outbound callers (`services/ai/url-fetcher.js`, legacy inbound proxy branches) are tracked for migration in `controls.yaml`.
4. **Abuse & Rate Throttling (`CTRL-20`):** Global MongoDB-backed rate limiting (`100` req / `60s` default) and per-integration rate limiters must remain enabled in production. Removing direct `X-Forwarded-For` header trust in `rate-limit.js` and adding dedicated `/auth/login` throttling are tracked in `controls.yaml`.
5. **Honest Representation:** Customer and auditor artifacts must never claim accreditation or formal attestation; current readiness statuses must always be read from `docs/compliance/controls.yaml`.

## Review Cycle
Reviewed quarterly and after any major architectural change or security incident.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Security & Compliance Lead | Initial policy authored against current checkout controls |
