# Data Flow & Record of Processing Activities (GDPR Art. 30 Template)

> **Purpose:** Machine- and audit-ready GDPR Article 30 Record of Processing Activities (RoPA) derived directly from the Integration Control Plane codebase (`backend/src/mongodb.js`, `backend/src/log-store/clickhouse/schema.js`, `backend/src/adapters/*`, `backend/src/services/communication/*`).
> **Usage:** Customers (Controllers) and deployment operators (Processors) complete the bracketed `[Deployment-Specific]` fields for each live installation. See `docs/compliance/controls.yaml` (`CTRL-29`, `CTRL-12`, `CTRL-13`) for live control status.

---

## 1. Controller / Processor Identification

| Field | Value |
|---|---|
| **Controller / Customer Entity** | `[Customer Legal Name, Address, DPO/Privacy Contact]` |
| **Processor / Platform Operator** | `[Operator / Self-Hosted Customer IT]` |
| **Product / Processing System** | Integration Control Plane (Integration Gateway) |
| **DPO / Security Contact** | `founder@icplane.com` (or `[Customer DPO Email]`) |
| **Deployment Region** | `[e.g., AWS ap-south-1 / eu-central-1 / On-Premises]` *(Note `CTRL-32`: software does not enforce multi-region pinning in shared DBs)* |

---

## 2. End-to-End Data Flow Summary

```
[Event Sources]                   [Integration Control Plane]                [Downstream Recipients]
- MySQL notification_queue  ───▶  - Express API & Event Workers       ───▶  - Customer HTTP Webhooks (HMAC)
- Kafka consumer            ───▶  - stage-runner Sidecar (isolated)   ───▶  - HL7 MLLP Partners (TLS 1.2+)
- HL7 MLLP listener         ───▶  - MongoDB (Authoritative Store)     ───▶  - Email (SMTP) / FCM Push
- Inbound HTTP API / Proxy  ───▶  - ClickHouse (Optional Analytics)   ───▶  - SMS (MSG91) / WhatsApp (Meta, Qikchat)
                                                                            - Alert Channels (Slack, Webhook, Email)
```

---

## 3. Processing Activities Register (Derived from Code Stores)

| Activity | Purpose of Processing | Data Subject Categories | Personal / Sensitive Data Categories | Stores & Collections (Code-Verified) | Recipients | Current Retention in Code (`CTRL-12`) |
|---|---|---|---|---|---|---|
| **A1. Event Ingestion & Routing** | Receive clinical/business trigger events from EHR/ERP sources and route to configured integrations | Patients, clinic customers, staff referenced in events | Patient Name, MRN, Phone, Email, DOB, Visit/Appointment/Billing IDs, arbitrary JSON/HL7 payloads | MySQL `notification_queue` (source), MongoDB `pending_events`, `processed_events`, `event_audit` | Customer-configured outbound integrations | `processed_events`: 6h TTL; `pending_events`: 7d after completion/failure; **`event_audit`: NO TTL (`ttl_idx` dropped in `mongodb.js`)** |
| **A2. Outbound Delivery, Retries & Tracing** | Transform payloads, execute stage pipelines, deliver HTTP/HL7/messaging requests, and trace attempts | Patients, end-recipients, partner contacts | Transformed request/response payloads, `searchableText` (Name/Phone/MRN when unredacted), target URLs, headers (`redactForStorage` applied to `execution_logs` & `delivery_attempts` when configured) | MongoDB `execution_logs`, `delivery_attempts`, `failed_deliveries`, `scheduled_integrations`, `held_outbound_deliveries`, `pending_deliveries`, `delivery_follow_ups`, `stage_runs`, `stage_jobs`, `stage_shadow`; ClickHouse `delivery_logs`, `delivery_attempts` | Customer-configured HTTP webhooks, HL7 receivers, MSG91, Meta WhatsApp, Qikchat, SMTP, FCM | `delivery_attempts`: 90d TTL; `stage_*` & `delivery_follow_ups`: 30d TTL; `failed_deliveries`: 90d after resolution only; ClickHouse: 30d column / 13mo row TTL; **`execution_logs`, `scheduled_integrations`, `held_outbound_deliveries`, `pending_deliveries`: NO TTL** |
| **A3. Inbound API Proxy** | Accept synchronous API requests from client apps and proxy/transform to partner endpoints | Patients, end-users | Request/response payloads, client IP (`INBOUND_MINIMAL_LOGGING` reduces storage when enabled) | MongoDB `execution_logs`, `error_logs`, local `/app/logs` | Customer-configured inbound target endpoints | `error_logs`: 30d TTL; `/app/logs`: 14d rotated files; **`execution_logs`: NO TTL** |
| **A4. Lookup & Cross-Reference Enrichment** | Map clinic/doctor/patient/partner identifiers across systems | Patients, clinicians, partners | Organization-defined lookup keys and values (e.g., doctor/clinic/entity mappings) | MongoDB `lookups`, entity cross-references | Internal delivery pipeline & downstream partner APIs | **NO TTL** |
| **A5. User Identity, Auth & Audit Logging** | Authenticate console/API/portal users, enforce RBAC, and record security/admin audit trails | Tenant admins, engineers, support personnel, portal viewers | Email, name, bcrypt `passwordHash`, `lastLogin`, IP address, user agent, audit diffs | MongoDB `users`, `api_keys` (SHA-256 `keyHash`), `portal_access_profiles`, `audit_logs`, `admin_audit`, `user_activities` | Internal administrators; optional SIEM/CSV exports | **NO TTL** (retained until manually purged or rotated) |
| **A6. Alerting & Operational Intelligence** | Notify operators of delivery failures, DLQ backlogs, event-source downtime, and daily reports | Tenant operators, support contacts | Alert recipient emails/Slack webhooks, failure payloads/snippets, daily HTTP summary metrics | MongoDB `alert_center_logs`, `alert_channels`, `daily_report_logs`, `scheduled_job_logs` | Configured email/Slack/webhook/WhatsApp alert channels; optional operator DeepSeek script (`daily-http-intelligence.script.js` if enabled) | `alert_center_logs` & `scheduled_job_logs`: 90d TTL; `daily_report_logs`: **NO TTL** |

---

## 4. Technical & Organizational Safeguards Summary

- **Encryption in Transit (`CTRL-09`):** HL7 MLLP defaults to TLS 1.2+; HTTP ingress relies on customer/operator reverse-proxy TLS; internal DB links do not require TLS by default.
- **Encryption at Rest (`CTRL-10`):** AES-256-GCM application-layer encryption for stored integration/gateway/alert/placeholder credentials (`secrets-at-rest.js`); event/log payloads rely on host/volume encryption.
- **Access & Tenant Isolation (`CTRL-05`, `CTRL-06`):** `authorizeRouter` RBAC and `orgId` query/body/portal scoping across core routers.
- **Minimization & Erasure Gaps (`CTRL-08`, `CTRL-12`, `CTRL-13`):** Field redaction (`stages/redaction.js`) is opt-in per org/integration; per-org retention and subject erasure APIs are currently `missing` in product code.
