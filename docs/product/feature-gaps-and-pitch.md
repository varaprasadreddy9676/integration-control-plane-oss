# Feature gaps and how to win customers from competitors

Status: draft for Sai. Written 2026-11-29 from (a) this repository's current code and docs and (b) public vendor documentation read on the same day. Competitor facts come from vendor docs and comparison pages; vendor-written comparisons are marked "(vendor claim)". Verify any number or licence term before using it in public material.

Legend for our status: **Have** (works today) · **Partial** (exists, with a named gap) · **Building** (in progress on a branch) · **Missing** (not built) · **Verify** (I could not confirm from code in this pass).

---

## 1. Who we are competing with

| Group | Examples | What their customers are trying to do | Why they would move |
|---|---|---|---|
| Webhook infrastructure | Hookdeck, Svix, Convoy | Send or receive webhooks reliably | Retention limits, per-event pricing, no scheduling, manual retry only, paywalled transforms, licence limits |
| Notification workflow (use case, not a product we build) | Knock, Courier, Novu | Delay, batch, throttle, digest, multi-channel sends | Cost per message volume, no self-hosting (mostly), no integration-engine features |
| Automation / iPaaS | Zapier, Make, n8n, Workato | Connect SaaS apps with visual flows | Not built for multi-tenant, regulated, self-hosted delivery; logs are not compliance records (vendor-neutral claim in several comparisons) |
| Healthcare integration engines | Mirth/NextGen Connect, Rhapsody, InterSystems Health Connect, Redox | HL7/FHIR routing, audit, replay | Heavy to run, licence changes (Mirth, verify dates), custom scripting for scheduling and reminders |
| Orchestration | Temporal, AWS Step Functions | Durable multi-step workflows | Needs engineers; no console, no delivery log, no tenant model |

Our position to defend: **one self-hostable, multi-tenant control plane for event-driven delivery, scheduled delivery and scheduled jobs, with a delivery trace, replay and a compliance posture** — not a general connector marketplace.

---

## 2. What we already have that competitors charge for or lack

Use these as the opening of any pitch. Status "Have" unless noted.

1. Outbound delivery with retries, DLQ with automatic retry worker (competitors: manual retry/replay) — docs/comparison.md.
2. Scheduled and delayed delivery, recurring sends, cancel on event, reschedule (Svix, Convoy, Hookdeck: none).
3. Scheduled jobs (cron/interval) with MySQL, MongoDB or API data sources.
4. Inbound integrations and event sources: HTTP push, MySQL, Kafka, HL7 MLLP. (Kafka/SQS/PubSub only in Convoy among webhook tools.)
5. Multi-tenancy: org-scoped data, roles, org hierarchy, per-org SSRF allowlist, tenant isolation tests.
6. Transformations in full async JavaScript plus a visual editor; steps (before send, after response, after delivery, on failure) with dry-run and trace.
7. Delivery trace with redaction, bounded stored bodies, search, replay, optional ClickHouse log store.
8. Secrets encrypted at rest, masked in the API, super-admin reveal.
9. Idempotency keys on event push, duplicate-skipped audit.
10. Circuit breaker per integration.
11. Audit log, alert center, daily reports, bulk operations, import/export, versions/history.
12. MCP server so an AI agent can create, test and diagnose integrations.
13. Compliance-ready pack (policies, controls matrix, evidence scripts). Describe implemented controls as compliance-ready; make no formal attestation claim.
14. Docker deployment; Node 22+, Mongo 9 supported.

---

## 3. Missing or weak features, grouped, with what to build and how to be better

Priority: **P0** blocks switching decisions, **P1** wins comparisons, **P2** differentiator, **P3** nice to have.

### 3.1 Flow building (steps)

| # | Feature | Who has it | Our status | Build, and how to beat them | Pri |
|---|---|---|---|---|---|
| 1 | Durable **send step** (second/third call after the first, with auth, retry, DLQ, log row) | Zapier/Make/n8n actions, Knock channel steps | Building (branch codex/steps-v2) | Reuse the real delivery sender so every step has the same retry, replay, circuit breaker and trace. Competitors' steps often lack replay per step. | P0 |
| 2 | Durable **wait step** | Temporal, Knock, Novu | Building | Fixed, dynamic (from event data), relative to a timestamp (e.g. 24 h before), and time window in the recipient's timezone; DST-correct; never sleeps inside a worker. Knock caps fixed delay at 365 days and re-reads recipient data on resume; match and extend with "skip, delay or move to next window". | P0 |
| 3 | **Condition / branch** | Every automation tool, Knock branch | Building | Safe expression evaluator (no eval); forward-only `goto`; a "why this branch" line in the trace. | P0 |
| 4 | **Wait for event** with timeout | Knock, Temporal signals | Missing (job 2) | First matching event claims the wait; later ones ignored; "matched" flag usable by later steps. Add match on our own event types and appointment key. | P1 |
| 5 | **Throttle** | Knock, Courier | Missing (job 2) | Per recipient or custom key, window up to 31 days, default 1; record "throttled" in the trace so support can explain a missing message. | P1 |
| 6 | **Batch / digest** | Knock, Courier, Novu | Missing | Collect events per recipient over a window, send one. Show the collected items in the trace. | P2 |
| 7 | **Data picker** between steps | Zapier, Make, n8n | Missing (job 2) | Click a value from a previous step's real output; show type and a sample. Removes template-syntax errors, the top authoring mistake. | P1 |
| 8 | **Test a step with the last real event**, step-by-step input/output | Zapier, Make, n8n | Partial (dry-run exists) | One click per step against a stored real event; show what each step received and returned. | P1 |
| 9 | **Reusable steps** (templates, shared snippets) | Zapier, n8n (sub-workflows) | Missing | Org-level library: "Send message", "OAuth token fetch", "WhatsApp then SMS". | P2 |
| 10 | **Flow templates** (ready scenarios) | All iPaaS | Partial (integration templates exist; Verify coverage) | Ship: reminder with quiet hours, WhatsApp→SMS fallback, appointment cancel on change, delivery-status follow-up. Time-to-first-working-flow is where competitors win. | P1 |
| 11 | **Version pinning** for in-flight runs | Knock (latest or pinned) | Missing | A scheduled or waiting run keeps the config it was created with; opt-in "continue on latest". Protects pending reminders from mid-flight edits. | P0 |
| 12 | Flow canvas with **parallel branches / fan-out within a flow** | Zapier paths, Make routers, Step Functions | Partial (multiple deliveries/actions) | After send/wait/condition ships, add visual branches. | P3 |
| 13 | **Sub-flows / call another integration** | n8n, Workato | Missing | Call by name with inputs and outputs. | P3 |
| 14 | Loops over arrays in a flow | n8n, Make | Missing (script can do it) | Visual "for each" with per-item results in the trace. | P3 |

### 3.2 Scheduling and timing (the healthcare edge)

| # | Feature | Who has it | Our status | Build, and how to beat them | Pri |
|---|---|---|---|---|---|
| 15 | Quiet hours / send window per recipient timezone | Knock time window, Courier | Missing (wait step) | Plus clinic-level default hours and holiday calendar. | P0 |
| 16 | **Exactly-once scheduled send** under crash, restart, two backends | Temporal | Partial; being proven by scheduled torture suite | Publish the test results; heartbeat on processing rows (Building). | P0 |
| 17 | Cancel by key, by subject, by event | Knock cancel key | Have (match + subject) | Add an explicit cancellation key at creation to match Knock and expose a bulk cancel with preview. | P1 |
| 18 | Resume accuracy | Knock resumes within ~1–5 s (vendor doc) | Partial (60 s scheduler interval) | Make interval configurable per org; add a due-soon fast path. | P2 |
| 19 | Missed-schedule policy (skip, send once, send all) | Temporal schedules | Partial (skips missed stage slots) | Per integration setting; shown in the console. | P2 |
| 20 | Timezone and DST correctness proof | — | Partial | Publish the DST/timezone test matrix (Lord Howe, Chatham, Kathmandu) as a pitch point; nobody does. | P1 |
| 21 | Recurring sends with end conditions | Customer.io, Courier | Have (verify end conditions) | Visible "next 5 occurrences" preview. | P2 |
| 22 | Calendar / appointment-aware reminders (T-24h, T-3h, expiry rules) | Not in generic tools | Have | Make this a headline: configured, not scripted. | P1 |

### 3.3 Delivery reliability

| # | Feature | Who has it | Our status | Build, and how to beat them | Pri |
|---|---|---|---|---|---|
| 23 | **Pause and hold** an integration, release later | Hookdeck | Missing | Queue events while paused; show queue depth; release in order, with an optional rate. | P1 |
| 24 | Per-destination **delivery rate** | Hookdeck (per second/minute/hour) | Partial (per-integration rate limit; stage hosts limited) | Per target host across integrations, with burst. | P1 |
| 25 | **Bulk recover by date range**, "replay missing" | Svix, Hookdeck | Partial (DLQ + replay) | Preview count, dry-run, then run; throttled so recovery cannot flood the target. | P1 |
| 26 | Endpoint **auto-disable and notify** after sustained failure | Svix-based setups (5 days in one vendor's setup) | Partial (circuit breaker) | Configurable policy; email/Slack/WhatsApp alert; one-click re-enable. | P1 |
| 27 | **Ordering guarantees** (per entity) | Hookdeck FIFO options, Kafka | Verify | Per-entity ordered delivery with a visible head-of-line indicator. | P2 |
| 28 | Multi-provider **failover** for one channel | Courier | Missing | Primary provider fails → secondary, with the choice shown in the trace. | P2 |
| 29 | Delivery guarantees page (at-least-once vs exactly-once, idempotency across retries) | Hookdeck's comparison page | Missing (doc) | Publish a precise statement with our test evidence. | P1 |
| 30 | Static egress IPs | Hookdeck (paid add-on) | Verify | Document how to pin egress in Docker/K8s. | P3 |
| 31 | mTLS to targets | Convoy | Verify | Per-integration client certificate, stored encrypted. | P2 |
| 32 | Head-of-line protection: one slow integration cannot block the org | — | Partial (found in test: 100 actions × 10 s blocked an org ~17 min) | Per-integration concurrency lane; fixed by moving waits to durable steps. | P0 |

### 3.4 Sources and destinations

| # | Feature | Who has it | Our status | Build | Pri |
|---|---|---|---|---|---|
| 33 | HL7 v2 MLLP in; FHIR resources in/out; HL7↔FHIR mapping | InterSystems, Oracle, IBM, Rhapsody | Partial (MLLP guide exists; FHIR Verify) | FHIR R4 parse/validate/build helper steps; HL7 field mapper in the console. | P1 |
| 34 | SQS, Pub/Sub, RabbitMQ, NATS sources | Convoy (SQS, Pub/Sub) | Missing (Kafka, MySQL, HTTP, MLLP have) | Adapter interface exists; add SQS and Pub/Sub first. | P2 |
| 35 | Postgres / SQL Server / Oracle sources and scheduled-job datasources | iPaaS | Partial (MySQL, Mongo) | Postgres first. | P1 |
| 36 | SFTP / file drop, CSV batch | Mirth, Workato | Missing | Poll-and-process with checkpointing. | P2 |
| 37 | Email-in, SMS/WhatsApp inbound replies | Knock/Courier (partial) | Verify | Needed for wait-for-reply. | P2 |
| 38 | Pre-built connectors for common healthcare and messaging providers (WhatsApp providers, SMS, EHR/HIS APIs) | Redox network, Zapier | Partial (templates) | A curated catalog with tested defaults; this is cheaper than thousands of connectors. | P1 |
| 39 | Outbound **embeddable customer portal** (customers manage their own endpoints) | Svix, Convoy | Partial (portal profiles exist; Verify) | White-label, no paid tier. | P1 |
| 40 | SDKs (Node, Python, Java, Go, PHP) | Svix 10+ languages (vendor claim) | Missing | Generate from an OpenAPI spec; start with Node and Python. | P1 |
| 41 | OpenAPI spec and Postman collection | Standard | Verify | Publish and test in CI. | P1 |
| 42 | Terraform / GitOps config as code | n8n environments, Workato | Partial (import/export) | Declarative config repo + CLI diff/apply. | P2 |

### 3.5 Operations, observability and scale

| # | Feature | Who has it | Our status | Build | Pri |
|---|---|---|---|---|---|
| 43 | SLO dashboard (delivery latency, success rate, backlog) | Hookdeck, Svix | Partial (health, analytics) | Separate gateway health from customer-target health: today `/health` goes critical when one customer target fails (found in testing). | P0 |
| 44 | Metrics export (Prometheus/OpenTelemetry), log streaming to SIEM | n8n log streaming | Verify | Prometheus endpoint + OTLP traces. | P1 |
| 45 | Real-time console updates (no polling) | Hookdeck, Svix | Missing (planned: SSE + Mongo change streams) | Already decided; keep a safety poll. | P1 |
| 46 | Horizontal scale proof (published numbers, multiple backends) | Convoy, Svix | Partial (bench harness, results in docs/benchmarks) | Publish resource-profile results with methodology. | P1 |
| 47 | Backups, point-in-time restore guide, DR runbook | Enterprise expectation | Partial (doc phases D1–D7) | Finish and test a restore. | P0 |
| 48 | Environments (dev/test/prod) with promote | Workato, n8n | Partial (versions, import/export) | Promote with diff; secrets stay per environment. | P2 |
| 49 | Data retention and erasure controls per org | GDPR/HIPAA need | Missing | Retention policy per collection, erasure by subject, with evidence. | P0 |
| 50 | Usage metering and quotas per org | SaaS tools | Partial (stage daily quota) | Per-org limits and a usage page. | P2 |

### 3.6 Security and compliance (needed to be allowed in the door)

| # | Feature | Who has it | Our status | Build | Pri |
|---|---|---|---|---|---|
| 51 | SSO (SAML/OIDC) and SCIM | Zapier (Team/Enterprise), Make, n8n, Workato | Missing | OIDC first, then SAML and SCIM. | P0 |
| 52 | MFA, password policy, lockout, session revocation | Table stakes | Missing | In the compliance gap list as P0/P1. | P0 |
| 53 | Tamper-evident audit trail, export | Workato (claimed mature) | Partial (audit log exists) | Hash-chained entries + signed export. | P1 |
| 54 | Custom roles and fine-grained permissions | Workato, Zapier Enterprise | Partial (custom-role overrides not wired) | Wire up; test with the authorization matrix. | P1 |
| 55 | Per-integration secrets via KMS/Vault | Enterprise | Partial (app-level key) | Pluggable key provider (AWS KMS, Vault). | P2 |
| 56 | Internal TLS and DB auth defaults | Enterprise | Partial | Compose profile with TLS between services. | P1 |
| 57 | Certifications (SOC 2, ISO 27001, HIPAA attestation) | Svix/Hookdeck SOC 2 | No independent attestation | Pitch as "audit-ready in weeks"; sign a BAA template when asked. | P2 |
| 58 | Destination SSRF controls for SQL/Mongo style targets | — | Partial (HTTP covered; test found `http://mongodb:27017` accepted at create time) | Reject internal hostnames at create time. | P1 |

### 3.7 Developer and operator experience

| # | Feature | Who has it | Our status | Build | Pri |
|---|---|---|---|---|---|
| 59 | **AI-assisted authoring** (describe → integration) | n8n AI, Zapier Copilot | Have (MCP + authoring guide) | Ship a guided "build with AI" panel in the console. Differentiator because the MCP can also test and diagnose. | P2 |
| 60 | Diagnose tool: "why did this not send?" | Rare | Have (diagnose_org tool) | Surface it as a console button; add plain-language reasons (throttled, outside window, cancelled, circuit open). | P1 |
| 61 | Change history with diff and rollback | n8n, Workato | Partial (versions) | One-click rollback with impact preview. | P2 |
| 62 | Sandboxed test target / request inspector | Hookdeck CLI/console | Missing | Built-in request bin for testing flows. | P2 |
| 63 | Local development CLI (tunnel, replay to localhost) | Hookdeck CLI | Missing | CLI: `icp listen`, `icp replay`. | P2 |
| 64 | Public status page and uptime reports | Hookdeck, Svix | Missing | Optional page per deployment. | P3 |

---

## 4. Where we can be genuinely better than each competitor

1. **Than Knock/Courier/Novu:** same delay/throttle/wait/digest vocabulary, but self-hosted, per-tenant isolated, with a compliance pack and an HL7/healthcare source set, and no per-notification pricing.
2. **Than Hookdeck/Svix/Convoy:** scheduling, step flows, DLQ with automatic retry, unlimited retention in your own storage, and a deeper tenant model (docs/comparison.md already argues this).
3. **Than Zapier/Make/n8n:** guaranteed delivery semantics (retry, DLQ, replay, circuit breaker) per step, audit-grade logs, tenant isolation; but match their authoring ease (data picker, test step, templates).
4. **Than Mirth/Rhapsody/Redox:** modern webhooks and REST, AI authoring, timezone-correct scheduled reminders configured not scripted, lighter to run. Mirth's licence change (2023 vs 2025 in different sources) is an opening; confirm the exact terms first.
5. **Than Temporal/Step Functions:** a console, delivery logs and trace without writing code.

---

## 5. Pitch material to prepare (per segment)

- **Switching guide per competitor** (one page each): concept mapping, what you gain, what you lose, migration steps, import tool. Priority: Hookdeck, Svix, Knock, Mirth.
- **Proof pack**: scenario suite results (106 scenarios), scheduled torture results, benchmark numbers by CPU/RAM profile, DST/timezone matrix, chaos test summary.
- **Compliance brief**: controls matrix, policies, evidence export, BAA/DPA outline, compliance-ready controls statement.
- **Cost comparison**: usage-based pricing of webhook SaaS vs self-hosted; build-it-yourself estimates are already in docs/comparison.md.
- **Demo flows** (5 minutes each): WhatsApp→SMS fallback; reminder with quiet hours and cancel on reschedule; DLQ bulk recover; AI builds an integration via MCP; trace explaining a skipped send.

---

## 6. Suggested order of work

1. P0 safety and trust: finish send/wait/condition steps, heartbeat and version pinning; head-of-line fix; separate gateway health from target health; retention/erasure; SSO and MFA; restore guide; scheduled torture results green.
2. P1 competitive parity: wait-for-event, throttle, data picker, step test on real events, pause/hold, bulk recover, auto-disable alerts, delivery rate per host, FHIR/Postgres/SQS adapters as needed, SDKs and OpenAPI, SSE realtime, published benchmarks.
3. P2 differentiators: digest, failover, reusable steps, templates catalog, environments, GitOps, KMS, request bin, CLI.
4. P3 later: sub-flows, loops, status page.

---

## 7. Decisions (made 2026-11-29, Sai delegated)

1. **First segment: webhook-infrastructure users (Hookdeck, Svix, Convoy).** Closest feature match, easiest switch (same concepts: sources, destinations, retries, replay), and our evidence is strongest there: scheduling, DLQ with automatic retry, unlimited retention, self-hosting, transformations included. Second: teams that send event-driven messages (reminders, alerts) over WhatsApp, SMS or email today with Knock, Courier or Novu. This is an integration use case, not a separate product: an inbound event, steps (wait, condition, throttle, send) and a provider call. Notification-product features (preference centers, in-app inbox, template design tools, a catalog of every provider) are out of scope unless a customer asks for them. Starts once send/wait/condition/throttle ship. Third: healthcare integration-engine users (Mirth, Rhapsody), once FHIR/HL7 mapping and the compliance evidence pack are polished.
2. **Licence: keep AGPL v3 for the public repo.** It is the line we draw against Convoy's Elastic licence. Revisit a commercial licence option only when an enterprise asks for one; it does not block the pitch today.
3. **No claims of unbuilt features.** Pitches and the public site may mention only features marked Have, with evidence. Features marked Building or Missing go on a dated public roadmap, labelled as planned. SDKs and the customer-facing portal stay off the claims list until they ship.
4. **Compliance wording:** "compliance-ready controls" with evidence and clear limits.

## Sources

- Hookdeck: https://hookdeck.com/docs/retries, https://hookdeck.com/docs/hookdeck-basics
- Knock: https://docs.knock.app/designing-workflows/delay-function, https://docs.knock.app/designing-workflows/wait-for-event-function, https://docs.knock.app/designing-workflows/throttle-function, https://docs.knock.app/designing-workflows/batch-function
- Svix: https://docs.svix.com/retries, https://www.svix.com/resources/glossary/webhook-retry/
- Convoy: https://github.com/frain-dev/convoy, https://getconvoy.io/core-gateway (licence and paywall details disputed across vendor pages)
- Courier / Novu: https://www.courier.com/docs/platform/sending/routing, https://docs.novu.co/platform/workflow/delay (comparisons are vendor-written)
- Automation tools governance (vendor and third-party comparisons): https://blog.n8n.io/enterprise-workflow-automation, https://www.workato.com/insights/workato-vs-n8n, https://zapier.com/blog/make-enterprise/
- Healthcare engines: https://www.intersystems.com/sa/resources/health-connect-fact-sheet/, https://www.nextgen.com/compare/2026-mirth-rhapsody
- Internal: docs/comparison.md, docs/design/integration-platform-overhaul.md, docs/compliance/*, scenario and scheduled-torture reports under docs/benchmarks/.
