---
id: POL-15
title: Business Continuity Policy
owner: Infrastructure Lead
review_cycle: Quarterly
last_reviewed: 2026-11-29
next_review: 2027-02-28
version: 1.0.0
controls: [CTRL-14, CTRL-33]
---

# Business Continuity Policy

## Purpose
Maintain resilient event ingestion, queuing, delivery, and recovery capabilities during process restarts, dependency outages, or infrastructure disruptions.

## Scope
Applies to the Express API server, background workers (`delivery`, `scheduler`, `pending-deliveries`, `dlq`, `follow-up`, `stage-job`, `scheduled-job`), `stage-runner` sidecar, MongoDB, optional ClickHouse, and external MySQL/Kafka event sources.

## Owner
Infrastructure Lead.

## Rules
1. **Health & Readiness Monitoring (`CTRL-33`):**
   - Liveness endpoint `/` returns lightweight process status; `/health` reports MongoDB, MySQL, ClickHouse shipper, and core worker heartbeats (`backend/src/worker-heartbeat.js`, `services/health-monitor.js`), returning HTTP `503` when draining or when core workers suffer hard failures.
   - Note current gaps tracked in `docs/compliance/controls.yaml`: `/health` is unauthenticated, `MEMORY_GRACEFUL_SHUTDOWN` defaults `false` in production, and health remains green if credential decryption fails (operators should include end-to-end authentication and decryption probes in recovery validation).
2. **Graceful Drain & Crash Recovery (`CTRL-33`):** On `SIGTERM`, `backend/src/index.js` enters draining mode, stops claiming new work, drains workers, closes DB pools, and writes `process-lifecycle` stop markers.
3. **Resilient Queuing & Degraded Modes:**
   - MongoDB remains authoritative for operational state; if ClickHouse is unavailable (`CTRL-33`), `LOGS_STORE=mongo` preserves delivery operations while the shipper buffers up to `maxPending` (`5000`).
   - If a configured MySQL event source is down, API/UI remain operational (`degradesHealth` = `warning`) and `Event Source Down` alerts fire after 30 minutes (`the documented release and recovery process`).
4. **High Availability & Capacity Limits (`CTRL-33`):** Availability depends on the deployment topology; the default Compose stack does not configure multi-node failover or CPU/memory limits. Regulated availability SLAs require container resource limits, process-manager restart supervision, and closed backup gaps (`CTRL-14`).

## Review Cycle
Reviewed quarterly and after any unplanned outage.

## Version History
| Version | Date | Author | Summary |
|---|---|---|---|
| 1.0.0 | 2026-11-29 | Infrastructure Lead | Initial business continuity policy |
