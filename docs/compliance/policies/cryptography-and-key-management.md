---
id: POL-04
title: Cryptography and Key Management Policy
owner: Infrastructure Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-09, CTRL-10, CTRL-11, CTRL-15]
---

# Cryptography and Key Management Policy

## Purpose
Define approved cryptographic algorithms, encryption-in-transit and encryption-at-rest requirements, key custody rules, and key rotation procedures.

## Scope
Covers `backend/src/utils/secret-crypto.js`, `backend/src/utils/secrets-at-rest.js`, `backend/src/data/credentials.js`, `backend/src/services/hl7/tls-options.js`, `backend/src/services/integration-signing.js`, `backend/src/scripts/rotate-gateway-secret-key.js`, reverse-proxy TLS termination, and database/volume encryption.

## Owner
Infrastructure Lead (key custody and TLS infrastructure) and Engineering Lead (application crypto).

## Rules
1. **Approved Algorithms:** Application-layer credential encryption must use `AES-256-GCM` with random per-record IVs (`secret-crypto.js`, `credentials.js`). Outbound webhook signatures and event hashing must use `HMAC-SHA256` / `SHA-256` with `crypto.timingSafeEqual` (`integration-signing.js`, `event-audit.js`).
2. **Encryption at Rest (`CTRL-10`):**
   - `installEncryptionAtRest(Collection)` (`secrets-at-rest.js`) must remain installed in `backend/src/mongodb.js` at all times so `integration_configs`, `integration_revisions`, `gateway_secrets`, and `alert_channels` store credentials as `enc:v1:...`.
   - Regulated deployments (HIPAA/SOC 2/GDPR/DPDP) must additionally enable underlying host/volume encryption (e.g., LUKS/EBS KMS) and MongoDB/ClickHouse encrypted storage because event payloads, logs, and secondary config fields (`sender-profiles`, `event-sources`, `signingSecrets`) are not yet encrypted at the application layer (tracked in `controls.yaml`).
3. **Encryption in Transit (`CTRL-09`):**
   - HL7 MLLP integrations must enforce `TLSv1.2` minimum and `rejectUnauthorized: true` (`tls-options.js`).
   - Production HTTP ingress must terminate TLS 1.2+ at a reverse proxy/ALB forwarding `X-Forwarded-Proto: https` so HSTS headers activate. Internal database/broker links (MongoDB, ClickHouse, MySQL, Kafka) in regulated deployments must enable TLS rather than relying on unencrypted bridge networks.
4. **Key Custody & Rotation (`CTRL-11`):**
   - `GATEWAY_SECRET_KEY` (64 hex chars) and `JWT_SECRET` (>= 32 bytes) must be randomly generated (`scripts/init-env.sh`), never derived from `MONGODB_URI`, and escrowed in the operator's password manager/secrets vault separate from database backups (`docs/compliance/policies/backup-and-disaster-recovery.md`).
   - Rotating `GATEWAY_SECRET_KEY` must use `backend/src/scripts/rotate-gateway-secret-key.js` (dry-run before `--commit`) with prior backup and post-rotation verification of `credential_placeholders` and live delivery auth headers (`auth-canary`).
5. **Integrity (`CTRL-15`):** Outbound webhooks should enable HMAC signing with the 300-second replay window. Adding cryptographic hash-chaining to `audit_logs` and re-verifying `event_audit.payloadHash` are tracked in `controls.yaml`.

## Review Cycle
Reviewed quarterly and before any key rotation or cryptographic library change.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Infrastructure Lead | Initial cryptography and key management policy |
