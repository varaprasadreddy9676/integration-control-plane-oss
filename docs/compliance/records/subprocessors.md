# Sub-Processor & Third-Party Service Register (Template)

> **Purpose:** Inventory of third-party service categories referenced in Integration Control Plane code and documentation (`GDPR Art. 28`, `HIPAA 164.308(b)(1)`, `SOC 2 CC9.2`, `ISO A.5.19–A.5.22`).
> **Important Distinction:** Most messaging, webhook, and AI integrations are **Customer-Configured** (configured and contracted directly by the customer/Data Controller via tenant credentials). Only infrastructure/hosting services used by a managed deployment are **Operator-Managed**.

---

## 1. Operator-Managed Infrastructure Sub-Processors (When Hosted / Managed)

*(For self-hosted deployments, the customer operates all infrastructure below directly.)*

| Sub-Processor / Category | Purpose | Data Processed | Repo / Doc Reference | DPA / BAA Required? | Status / Notes |
|---|---|---|---|---|---|
| **Cloud Hosting & Compute Provider** *(e.g., AWS / customer cloud)* | Host backend API, workers, Nginx frontend, MongoDB, and optional ClickHouse | All runtime data, logs, and encrypted configs | `docker-compose.yml`, `docs/guides/DOCKER.md` | Yes (DPA + BAA for ePHI) | `[Provider Name & Region]` |
| **Offsite Backup Storage** *(e.g., AWS S3 / S3-compatible, Azure Blob Storage)* | Store backups when configured by the operator | Data selected by the operator | `docs/design/deployment-and-data-protection.md` | Yes (DPA + BAA for ePHI) | `[Bucket Region & Encryption Config]` |
| **Managed Database / Analytics Hosting** *(if externalized)* | Managed MongoDB (`MONGODB_URI`) or ClickHouse (`CLICKHOUSE_URL`) | Configuration, queues, execution/delivery logs | `backend/src/config.js`, `docker-compose.prod.yml` | Yes (DPA + BAA for ePHI) | `[Self-managed or Atlas/Cloud Vendor]` |

---

## 2. Customer-Configured Providers & Connectors (Referenced in Code)

These services are **not** globally enabled by the platform; they execute only when a customer configures credentials, sender profiles, presets, or scheduled scripts for their organization.

| Category | Provider / Protocol Referenced | Purpose | Code Reference | Customer-Configured vs Operator |
|---|---|---|---|---|
| **SMS Provider** | **MSG91** (`api.msg91.com`) | Transactional DLT-compliant SMS delivery | `backend/src/services/communication/adapters/sms-msg91.js` | Customer-Configured (`authKey`, `senderId`) |
| **WhatsApp Provider** | **Meta WhatsApp Cloud API** | Template and session WhatsApp messaging | `backend/src/services/communication/adapters/whatsapp-meta.js`, `backend/src/services/notifications/plugins/whatsapp.js` | Customer-Configured (token, phone number ID) |
| **WhatsApp Provider (Preset)** | Customer-selected provider | WhatsApp delivery and optional delivery-status follow-up | `backend/src/services/delivery-follow-up-presets.js` | Customer-Configured (target URL + integration auth) |
| **Email Transport** | **Customer SMTP / Relay** *(e.g., Gmail SMTP / custom relay)* | Transactional emails and failure alert emails | `backend/src/services/communication/adapters/email-smtp.js`, `backend/src/services/notifications/integration-mailer.js` | Customer-Configured (SMTP host, credentials) |
| **Push Notifications** | **Firebase Cloud Messaging (FCM)** | Mobile push notification dispatch | `backend/src/services/communication/adapters/push-fcm.js` | Customer-Configured (service account / project) |
| **Alerting / Collaboration** | **Slack Incoming Webhooks** | Operational failure & backlog alerts | `backend/src/services/notifications/plugins/slack.js` | Customer-Configured (webhook URL per alert channel) |
| **AI / LLM Providers** | **DeepSeek** (`api.deepseek.com`, optional operational scripts) | Optional AI narration in scheduled monitoring/HTTP-intelligence scripts when `DEEPSEEK_API_KEY` is provided | `backend/src/scripts/daily-http-intelligence.script.js`, `backend/src/scripts/production-evidence-monitor.script.js` | Operator/Customer Script-Configured (opt-in via env key; off when unset) |
| **External Documentation Fetcher** | **Arbitrary HTTP/HTTPS Spec URLs** | Fetch customer-supplied OpenAPI/Swagger URLs during AI-assisted setup | `backend/src/services/ai/url-fetcher.js` | Customer-Initiated URL input |
| **Downstream Customer Targets** | **Custom HTTP Webhooks & HL7 MLLP Receivers** | Deliver customer integration events to EHRs, CRMs, analytics, and partner APIs | `backend/src/processor/delivery-engine.js`, `backend/src/services/hl7/mllp-client.js` | Customer-Configured |
| **Upstream Event Sources** | **External MySQL / Kafka Brokers** | Read pending events from customer databases or Kafka topics | `backend/src/adapters/MysqlEventSource.js`, `backend/src/adapters/KafkaEventSource.js` | Customer-Configured |

---

## 3. Approval & Change Notification Checklist

- [ ] Verify whether customer deployment is Self-Hosted or Operator-Managed.
- [ ] Confirm DPAs/BAAs are executed for all Operator-Managed infrastructure vendors above.
- [ ] Confirm customer holds direct agreements/BAAs for any Customer-Configured messaging, EHR, or AI endpoints receiving PHI/PII.
- [ ] Review this register quarterly under `POL-13` (`CTRL-30`).
