# Integration platform overhaul — final

The one-line thesis: **an integration is a trigger, one or more deliveries, and
for each delivery an ordered list of scripted steps pinned to a hook. The
product's job is (1) to let a developer edit that list directly and (2) to record
everything that happened, per step, per attempt, with nothing sensitive stored.**

What follows is grounded in what already runs: the step engine, the recorder, the
attempt runner, the delivery-log store, delayed delivery and lifecycle rules. The
overhaul mostly *collapses* what exists into one coherent surface and closes the
recording gaps. It must not drop anything production depends on (section 1.3).

---

## 0. Scope

**In scope:** outbound integrations triggered by an event, sent immediately,
delayed, or recurring. This is where the step model, the editor and the trace
apply.

**Out of scope for this overhaul (keep their current models):**
- *Inbound proxies* answer the caller synchronously and shape the response sent
  back. Steps may come to them later, but their request/response contract is
  different and is not redesigned here.
- *Scheduled jobs* (script jobs, data-source jobs) run on a timer with no event
  and no target. They keep their own runtime, logs and screens.

---

## 0.1 Design rules (so there is no next overhaul)

This overhaul should be the last structural one. Later work extends the product;
it does not reshape it. These rules decide every review:

1. **A small core that is frozen.** The core is: trigger, delivery (target,
   timing, lifecycle, retry and send policy), steps on hooks, and the recorder.
   Changing the core needs a schema version bump and an explicit migration (5).
   Everything else is an extension.
2. **Growth only through extension points.** New capability arrives as one of:
   a runner (`stages/runners/*`), a hook, a provider profile (8.1 C), a step
   starting point, or a trigger source adapter. If a feature fits none of these,
   that is a design review, not a patch.
3. **No industry or vendor in the core.** Engine code, schemas, API fields and UI
   copy never name an industry (appointments, bills, patients), a vendor, or a
   tenant. Vendor knowledge is a provider profile (data). Domain knowledge is the
   integration's own configuration and scripts. The test: *if a new industry or a
   new vendor needs an engine code change, the design is wrong.* Legacy names that
   exist today (for example `metadata.appointmentReminder`) are read through the
   compatibility layer only and are never written again.
4. **Versioned, additive contracts.** Integrations and steps carry
   `schemaVersion`. API changes are additive; removals go through a deprecation
   window with the compatibility layer in between. The authoring guide is tested
   against the validator so docs and behaviour cannot drift.
5. **Config is data, and data is validated once.** One validator for every way an
   integration enters the system: API, editor, import, duplicate, templates, MCP.
6. **Scale is designed in, not added later** (4.5).

---

## 1. The model (canonical)

```
Integration
├── trigger            event type (+ org scope)
├── deliveries[]       one or more targets, each:
│     ├── target       protocol, url, method, auth (NONE default)
│     ├── retryPolicy
│     ├── timing       immediate | delayed | recurring | batch, + send window (1.2)
│     ├── ordering     none | per entity                        (1.2)
│     ├── lifecycle    subject key + rules on other events      (1.2)
│     └── stages[]     ordered, ≤20 total, ≤10 per hook          (1.1)
└── (metadata, signing, version, template link)                  (10.3)
```

### 1.1 Steps

A **step** (`backend/src/stages/authoring-guide.js`, `config.js`):

```js
{
  id,                     // unique, letters/digits/_/-, starts with a letter
  name,                   // what the user calls it
  hook,                   // before_send | after_response | after_delivery | on_failure
  effect,                 // gate (may skip/fail) | observe (records only)
  runner,                 // { type: 'script' | 'http' | 'url-check', config }
  schedule,               // after_delivery only
  outputs,                // [{ name, type }] the data it hands on
  verification,           // after_delivery: status words that mean "resend"
  retryStage,             // allow the step itself to be retried
}
```

Runners today are `script`, `http` and `url-check` (`stages/runners/`). Limits are
in `stages/config.js` (`maxStages: 20`, `maxPerHook: 10`).

Hook semantics are already defined and are exactly the user's mental model:

| Hook | When | May do |
|---|---|---|
| `before_send` | request built, before the call; re-runs each retry | `skip()`, `fail()`, hand `data` to the send |
| `after_response` | after the target answers | `fail()` when the answer means it didn't work, record |
| `after_delivery` | after an accepted send, **on a schedule** | follow-up; returns `PENDING` until `{ status, done:true }` |
| `on_failure` | once the delivery has finally failed | notify/record, observe only |

The script contract (`stages/runtime/child.js`, `contracts.js`):

```
async function (ctx) → { status, data, done }   |   skip(reason) / fail(reason, {retry})
ctx.event · ctx.delivery.{request,response,status} · ctx.stages.<id>.output · ctx.vars · ctx.inputs
helpers: http.*, http.getBuffer, lookup(value, type), log(...), emit(eventType, data)
rules: ctx read-only · no require/import · no timers that outlive the step · secrets never in scripts
```

Inside one delivery, every "complex thing" is a step with a script: a transform,
a condition (`if → return skip("…")`), a follow-up, a lookup. What a step cannot
do is reach across events, which is why timing and lifecycle are part of the
delivery (1.2), not steps.

### 1.2 Timing and lifecycle (first-class, not steps)

Production already relies on these: reminder-style deliveries that are sent at a
time derived from the event, and that a later cancellation or change must cancel
or move. A step runs inside one delivery and cannot find a send that an
earlier event scheduled, so these stay part of the delivery.

```js
timing: {
  mode: 'immediate' | 'delayed' | 'recurring' | 'batch',
  // delayed: one of
  at:       { script },                                       // returns a timestamp (today's schedulingConfig.script)
  relative: { hoursBefore, startAt: { datePath, timePath } | { dateTimePath }, timezone },
  expireAfterMs,                                              // skip if this late (today: scheduler maxReminderOverdueMs, 1 h)
  // recurring: today's recurring config, unchanged
  // batch: collect deliveries and send them as one request
  batch:    { maxItems, maxWaitMs, groupBy: 'partner' | 'entity' },
  // any mode: only send inside these hours; outside them, defer to the next opening
  window:   { days: ['mon', …], from: '09:00', to: '20:00', timezone },
}

ordering: 'none' | 'per-entity'                               // per-entity: one at a time, in event order, per entity and target

lifecycle: {
  subject: { key, paths: [...] },                             // today's subjectExtraction
  rules: [ { onEvents: [...], action: 'cancel' | 'reschedule' | 'replace' | 'ignore', matchKeys: [...] } ],
}
```

- `relative` generalises today's `metadata.appointmentReminder` setting, so a
  delivery has **one** source of truth for its send time. Today a reminder route
  carries both that setting and an older `schedulingConfig.script` that it
  overrides. The migration keeps exactly one.
- The ordering and dispatch safeguards behind reminders (queue-ID revisions,
  claim-time dispatch authorisation, one row per subject, no resend after an
  interrupted dispatch) remain engine behaviour, not configuration.
- Rule actions map one-to-one onto today's `CANCEL_PENDING`, `RESCHEDULE_PENDING`,
  `REPLACE_EXISTING` and `IGNORE`.

### 1.3 What existing deployments depend on (must survive every slice)

- Immediate, delayed and recurring delivery, including the reminder safeguards.
- Lifecycle rules: cancel and move pending sends on later events.
- Existing integrations already switched to steps.
- Follow-up checks (`after_delivery`), replay and verified replay.
- Runtime: production runs in Docker on Node 26; this runtime is not a design constraint.

### 1.4 Future-proofing

A runner is a module that registers `{ type, label, hooks, fields, execute }`
(`stages/runners/*`). New runner types are additive and don't touch the engine.
Steps do **not** carry a `schemaVersion` today; this plan adds one (section 5) so
fields can evolve without breaking stored integrations.


### 1.5 Captured references and entity cross-references

Partners often answer with values that matter later: their own ID for a record
we sent, a booking number, a message ID, a status URL. A common case is an **ID
cross-reference**: a record is registered with a partner, the partner returns its
ID for it, and every later message about the same record, days or months later
and from any integration, must carry that partner ID. The platform handles this
generically: a step declares what to keep and where, and later steps declare
what they need. No field is named after a vendor or an industry.

**Entities.** A kept value belongs to an **entity**: a type and a key read from
each event (for example type `customer`, key path `customer.id`). The entity type
and key path are configuration, so the same mechanism serves customers, orders,
devices or patients. Different events about the same entity (registered, updated,
document produced) all resolve to it.

**Partners.** A reference is stored under a **partner** name (a provider profile,
8.1 C, or a named connection), not under one integration, because several
integrations talk to the same partner and one entity can have IDs at several
partners:

```
org + entity (customer 123) + partner (records-vendor) + name (customerId) → "V-998"
```

**Keeping a value** (step definition and script):

```js
outputs: [
  { name: 'customerId', type: 'string', keep: 'entity', partner: 'records-vendor' },
  { name: 'statusUrl',  type: 'string', keep: 'delivery' },
  { name: 'messageId',  type: 'string', keep: 'delivery', index: true },
]
return { status: 'OK', data: { customerId: body.id, statusUrl: body.links.status, messageId: body.msgId } };
```

- `keep: 'delivery'`: attached to this delivery, shown in its trace and summary.
- `keep: 'entity'`: also saved as a cross-reference for the entity and partner,
  readable by any later step as `ctx.refs['records-vendor'].customerId`.
- `index: true`: searchable ("find the delivery for partner ID A-123") and used to
  correlate partner callbacks: a callback carrying that ID is matched to the
  original delivery and appended to its trace. Only indexed values must be unique.

**Needing a value.** A step declares what it requires and what to do when the
reference does not exist yet:

```js
requires: [ { partner: 'records-vendor', name: 'customerId', whenMissing: 'wait', waitUpTo: '24h' } ]
```

- `wait` (the default for cross-references): hold the delivery until the
  reference appears, up to the limit, then send. This covers a follow-on event
  arriving before the registration has completed. It reuses the existing held
  deliveries mechanism, and the hold and its release appear in the trace.
- `skip`: do not send without it, and record why.
- `fail`: treat the missing reference as an error.

**Lifetime and corrections.**
- Entity cross-references do not expire by default; delivery-scoped values follow
  log retention (9.1).
- A new value for the same entity, partner and name replaces the current one;
  every earlier value stays in the delivery history.
- Existing records that predate an integration are filled by an import (file or
  API) or by a step that looks the record up at the partner once and keeps the
  result.
- A **References** view per entity lists its IDs at every partner, with search,
  manual correction and an audit entry for each change.
- If the source system also needs the partner ID, a step writes it back through
  that system's API; the gateway's reference store remains the source of truth
  for integrations.

**Two stores, on purpose.**
- *On the delivery, append, never overwrite.* Capturing a value adds a "value
  captured" event to the delivery; its current summary shows the latest values,
  so it reads as the same record updated. The log stays trustworthy evidence with
  a full history, and concurrent writers (response step, follow-up checks,
  callbacks, retries) cannot overwrite each other.
- *A separate reference store for later use.* Cross-references and indexed values
  live in a small MongoDB collection, keyed by (org, entity type, entity key,
  partner, name), with a unique index on (org, partner, name, value) for indexed
  values. It is separate from the logs because:
  - lifetimes differ (log detail expires; a cross-reference lives as long as the
    entity);
  - it must be readable immediately, while log writes are batched and may be
    queued during an outage;
  - correlation needs the unique index;
  - lookups never touch the large log store.
Both are written together when a value is captured; neither replaces the other. Write order and failure semantics are fixed: the MongoDB reference is written first and is the source of truth; the ClickHouse delivery append is best-effort and is reconciled through the same outbox replay as every other log event, so a logging outage can delay the append but never a later lookup.

**Rules.** Values are typed and validated against the declared outputs; limits
are 20 kept values per delivery and 512 characters per value; masking and field
redaction (2.4) apply before storage; a value is never a credential; every read
and write is scoped to the org.

---

## 2. Observability — record everything, per step, per attempt

This is the heart of the request: for **every** step show exactly what happened.
That means the HTTP request as a curl and its response, each retry with its
response, and script output and logs, all in the delivery log.

### 2.1 What already exists (do not rebuild)

- `stages/recorder.js` is the single path every step HTTP call takes. It records
  method/url/request headers/request body/status/response headers/response body/
  duration, **masked then capped**, per call, at recording levels
  `full | errors-only | summary`.
- Retries: `stages/attempt.js` runs the hooks per **attempt**, and every attempt
  carries its own inline `records`. Delivery retries and step retries are separate
  attempts, so the raw data for "each retry and its response" exists.
- Script logs: `stages/runtime/child.js` maps `console.log/info/warn/error` to
  `log(…)`. The recorder keeps them, capped at 100 logs × 2 kB.
- Masking and limits: `stages/mask.js` scrubs **credentials** everywhere. Caps are
  256 kB request, 1 MB response and 10 MB binary per call.
- Curl: the frontend already composes one in `features/logs/components/FollowUpChecks.tsx`
  and syntax-highlights it in `LogCodeViewer.tsx`.
- Log reads: there are three today, `GET /logs/:id`, `GET /execution-logs/:traceId`
  and `GET /execution-logs/:traceId/timeline`.

### 2.2 The record that must land in every delivery log

`data/execution-logs.js` already stores `steps[]` and per-attempt `records`. The
canonical shape each step contributes:

```js
{
  step: { id, name, hook, runnerType },
  attempt: 1,               // delivery attempt number
  status: 'OK' | 'SKIPPED' | 'FAILED' | 'RETRYING' | 'PENDING' | 'DONE',
  startedAt, durationMs,
  input: { … },             // ctx.event, prior step outputs and ctx.refs, masked
  held: { reason, until },  // set when a required reference was missing (1.5)
  result: { status, data }, // masked, capped
  kept: { externalId: 'A-123' },  // values kept by this step (1.5)
  error: { code, message },
  logs: [ { level, at, message } ],
  calls: [ {                 // one per HTTP call this step made
    id, at, method, url, requestHeaders, requestBody,
    statusCode, responseHeaders, responseBody, durationMs, error
  } ],
  retries: [ /* nested or sibling records for step retries */ ],
}
```

### 2.3 Gaps to close (the actual work)

1. **One trace read.** Choose **one** of the three log reads (2.1) to return the
   full step × attempt tree in the shape above, render it, and retire the others
   once the UI no longer calls them.
2. **Curl for every call, not just follow-up checks.** Apply the existing helper
   to the send and to each retry, built from the masked record so credentials and
   redacted fields never appear in the curl string.
3. **Retries as a visible list.** Present attempt 1 → 2 → 3, each with its own
   curl and response. Never collapse them.
4. **Script output as first-class UI.** `logs[]` and `result` render as a
   "console" pane per step.
5. **Per-step dry-run.** Extend the existing `POST /stages/test` (also behind the
   MCP `test_stage` tool) to run one step, or one delivery, against a sample event
   and return the same record shape without writing a delivery. Do not add a
   second test endpoint.
6. **Redaction proof.** A contract test asserting that no unmasked credential and
   no redacted field ever reaches `calls[]`, `logs[]`, `result` or a curl.

### 2.4 Personal and sensitive data

`mask.js` hides credentials, not personal data. At `full`, names, phone numbers,
addresses and any regulated fields in the payload are stored in every attempt and
appear in curls.

- Add **field-level redaction**: an org default plus a per-delivery list of payload
  paths (for example `customer.phone`, `customer.name`). The recorder replaces
  them before anything is stored. The real send is unaffected.
- The trace shows that a value was redacted, so developers know it was present.

---

## 3. Frontend overhaul

### 3.1 Create / edit — one document

The nine sections collapse to a single document:

```
Name            Order → Fulfilment
When            ORDER_CREATED ▾
Deliveries      [ Delivery 1 ▾ ]   + Add delivery

Delivery 1      POST  https://scheduling.example/hooks/…   auth: None ▾
                Send: Immediately ▾  (Immediately · At a time · Repeating)
                Retries 3 · timeout 30 s (collapsed)
                Cancel or move when…  (collapsed; shown when Send ≠ Immediately)

STEPS
 1  Before send       Build the request      [script]  ✓ run   ⋯
 2  After response    Was it accepted?       [script]  ✓ run   ⋯
 3  Later             Ask provider status    [script]  ✓ run   ⋯
 4  On failure        Alert Slack            [script]  ✓ run   ⋯
 + Add step  (When ▾ · Start from ▾ Blank · Skip when… · Map fields · Ask provider status)

                [ Run all steps ]      Save draft     Create integration
```

- One primary action, Create; draft is secondary. No optional field blocks it.
- **Starting points, not builders.** "Add step" offers a few plain starting points
  that write an ordinary, editable script (for example *Skip when a field is
  empty*). Operations staff get a head start and developers see the code. There
  is one representation: the script.
- All four hooks are created inline from the same picker, grouped by hook. Nothing
  is hidden behind "Advanced".
- The authoring guide becomes the inline help of the script editor: what this step
  sees, may do and must return, the helper list, and a copyable example.
- **Delete:** the layout switch, the per-integration condition builder, the
  per-integration lookup configuration, the review modal and the readiness
  checklist.
- **Keep:** the lookup tables screen. `lookup(...)` reads tables someone must
  maintain; only the per-integration lookup wiring goes. Also keep timing and
  lifecycle as compact delivery fields (1.2), not as builders.

### 3.2 Delivery log — a step/attempt timeline

Replace the current trace with a timeline grouped by attempt and step:

```
Delivery #3 · FAILED · 2 attempts
  Attempt 1
    before_send  Build the request   OK    184 ms   [logs] [curl]
    send         POST scheduling…    401    92 ms    [curl] [request] [response]
    after_response  Was it accepted? FAIL   "401 Unauthorized"
    retry         Retry policy        → attempt 2 after 30 s
  Attempt 2
    before_send  Build the request   OK    …
    send         POST scheduling…    200    88 ms
    after_response  Was it accepted? OK
    after_delivery  Ask provider     PENDING (next check in 5 m)
```

Each row expands to: **curl** (copy button), request headers and body, response
status, headers and body, and **script logs**. Retries are never hidden; they are
the next attempt block. Filters: by step, by hook, by status. "Replay" reuses the
existing `stages/replay.js` and `stages/verified-replay.js`.

For a delayed delivery the timeline starts with its scheduling record: when it was
scheduled, for when, and any later cancel or move with the event that caused it.

---

## 4. Backend overhaul

Most of the engine and recording already exist. The work is **canonicalising the
API** and **finishing the trace surface**.

### 4.1 One create/update contract

```js
POST /integrations
{ name, eventType, scope?, deliveries: [ { target, retryPolicy?, timing?, lifecycle?, stages[] } ], isActive }
→ { error, code, fields? } on failure   // one shape, field-level where possible
```

- Required: `name`, `eventType`, and at least one `delivery` with a `target.url`.
  Everything else defaults server-side: method POST, auth NONE, retries 3, timeout
  30 s, timing immediate, scope include-children.
- Legacy fields (`targetUrl`, `httpMethod`, `outgoingAuthType`, `transformation`,
  `responseTransformation`, `deliveryFollowUp`, `deliveryMode`, `schedulingConfig`,
  `subjectExtraction`, `lifecycleRules`, `conditionConfig`, `lookups`, `actions`,
  `metadata.appointmentReminder`) are read through a **compatibility layer** that
  maps them onto `deliveries[]`. There are never two sources of truth: the
  migration (5) rewrites stored integrations, and new writes use only v2.
- One validator (reuse `stages/config.js` validation) across outbound, duplicate,
  import and templates.
- Idempotency key on create. Post-insert side effects (revision capture, audit)
  are isolated, so a secondary failure can't turn a committed create into a
  retried duplicate.
- Defaults for `timeoutMs`/`retryCount` move into the data layer.

### 4.2 Test / dry-run

The existing `POST /stages/test` is extended to run one step, or one whole
delivery, against a sample event (default) and return the **same record shape**
as a real run, without persisting a delivery. A live call to the destination is a
separate, explicit option that asks for confirmation. This powers "Run" per step.

### 4.3 Trace read model

The chosen trace read (2.3.1) returns `{ delivery, scheduling?, attempts: [ { attempt, steps: [record] } ] }`
from the existing `steps[]`/`records` projection. It is one stable shape the UI
renders, with per-org isolation already handled.

### 4.4 Retention and safety

- Recording defaults to `full` with a **byte budget per integration**. An
  integration that exceeds it drops to `errors-only` automatically and says so in
  its trace.
- Retention follows 9.1, which is the single source for these numbers: events and
  summaries 13 months, bodies and script logs 30 days, hourly statistics
  indefinitely (all configurable per org). Measure production volume in slice 1 and
  confirm before the 13-month default is set.
- `execution_logs` is already the heaviest collection. New reads use indexed
  fields only (`_id`, or `integrationConfigId` plus `createdAt`).

### 4.5 Scalability

The same design must hold at a hundred times today's volume without a rewrite.

- **Stateless workers, durable queues.** Delivery, scheduler and follow-up
  workers keep no state in memory beyond one claimed item. Any number can run in
  parallel; claims are atomic (the scheduler's claim and dispatch authorisation
  already work this way).
- **Idempotent by key.** Every unit of work is keyed by event identity +
  delivery + attempt, so a crash or a duplicate event can be retried safely.
  Event identity is configurable per trigger (which payload paths define "the
  same event"), defaulting to a hash of the whole payload, instead of rules
  written in code for particular event types.
- **Fair sharing.** Rate limits and concurrency caps apply per tenant **and** per
  provider host, so one busy tenant or one slow partner cannot starve the rest.
- **Bounded storage.** Recording budgets and retention (4.4) keep the log store's
  growth proportional to volume, not to verbosity. Every new query ships with the
  index that serves it.
- **Isolation.** Every read and write is scoped by org, as today; the trace and
  the subject view (8.1 A) never cross orgs.
- **Runtime-neutral.** Nothing depends on one host's setup; production runs in Docker.

---

## 5. Migration and future-proofing

1. **Ship the new payload as `schemaVersion: 2`.**
2. **Migrate explicitly, not lazily.** Use the existing step-migration CLI
   (`backend/src/scripts/stage-migration.js`: plan, shadow, report, switch,
   rollback), which moved existing integrations. Lazy conversion on first
   write would leave untouched integrations on the old shape indefinitely.
3. **Prove parity before switching.** In shadow, each integration's outcomes must
   match: what is sent, skipped, scheduled, cancelled and moved.
4. **Timing has one source.** Integrations that carry both a reminder setting and
   a scheduling script migrate to one `timing` value, and the report lists every
   one so a person confirms the send times.
5. **The runner registry is the extension point.** Adding a runner (`notify`,
   `lookup-write`, `store`) is a new module plus a field schema, with no engine
   change.
6. **Hooks are additive.** A new hook is a new lifecycle point; existing scripts are
   unaffected.
7. **The authoring guide is the contract.** It documents what a step may do for
   humans and for AI/MCP agents. Keep it the single source, tested against
   `config.js`.

---

## 6. Phased plan

Ordered so each slice stands on the one before. The cheapest, highest-value slice
comes first because the recording already exists.

| Slice | Scope | Risk |
|---|---|---|
| **1 — Trace** | One trace read with the step × attempt shape; log-detail timeline with curl, request, response and logs per step and per retry; scheduling record for delayed deliveries; measure production log volume | low |
| **2 — Redaction** | Field-level redaction in the recorder; contract test that no credential or redacted field reaches the trace or a curl | low |
| **3 — Contract** | `deliveries[]` payload with timing and lifecycle; legacy read mapping; one validator; one error envelope; server defaults; idempotency | medium |
| **4 — Dry-run** | Extend `POST /stages/test` to steps and whole deliveries, returning the real record shape | low |
| **5 — Editor** | One-document editor on the v2 contract; starting points; per-step Run; delete the builders listed in 3.1 | medium |
| **6 — Migration** | Explicit v2 migration with shadow parity, switch and rollback; retention budgets | medium |
| **7 — Watchfulness** | Silence detection and auth canaries; shadow versions and one-click rollback for any config change (8.1 B, G) | low–medium |

Every slice ships with its own rollback and runs in the production container runtime.

**Acceptance criteria**
- A developer creates a working integration with name + event + target + zero steps.
- A 20-step integration (transform, condition, two destinations, follow-up, lookup
  write) is the same UI, just more rows.
- Every delivery log shows, per attempt and per step: curl, request, response,
  script logs, and each retry separately.
- No unmasked credential and no redacted field ever appears in a curl, a body, a
  log line or a result.
- The create form has one primary action, and no optional field blocks it.
- Delayed and lifecycle behaviour is unchanged: booking schedules the reminders,
  cancellation cancels them, and a change (same or new subject ID) moves
  them. Preserve this behavior when changing the workflow engine.
- Existing integrations must produce identical outcomes before and after a
  migration, proven in shadow.

---

## 7. Decisions (owner's open questions, answered)

1. **Recording default:** `full`, with a per-integration byte budget that drops a
   high-volume integration to `errors-only` automatically.
2. **Step test:** sample event by default. A live call only as an explicit,
   confirmed option.
3. **`on_failure` / `after_delivery` steps:** created inline from the same picker,
   grouped by hook.
4. **Retention:** full traces about 7 days, then `summary` about 90 days. Final
   numbers after measuring volume in slice 1.

Still open: whether inbound proxies adopt steps in a later overhaul (section 0).

---

## 8. Further ideas

The creation flow itself is covered in `integration-creation-review.md` and
`integration-creation-experience.md`. These ideas cover running the product:
finding what happened, noticing what didn't, and changing things safely. Each one
comes from a real situation in operating it.

**None of them changes the core (0.1).** Each lands through an extension point or
an additive API, so they can be adopted one at a time, or never, without another
overhaul. Two belong in the contract slice because they define delivery fields
once: provider profiles (C) and send policy (F). Everything else is optional.

### 8.1 Backend

**A. Subject view: everything that happened to one business object.**
Support's real question is "did this customer get the message?". Today that means
searching logs per integration and per day. Every delivery already stores its
subject keys (lifecycle `subject`, 1.2). Index them, and add one read: give a key
(an order ID, a booking ID, a phone number) and get every delivery, scheduled send,
cancellation and move across all integrations, in time order. *Fits slice 1.*

**B. Silence detection.** The worst failures were quiet: credential decryption
broke and calls to one partner failed for about 64 hours while health stayed green. Add two
watchers:
- *Source silence:* an org's event checkpoint stops advancing, or its event volume
  drops far below its usual level for that hour.
- *Canary per auth type:* every few minutes, build auth headers for one integration
  of each auth type (no send) and alert when that fails.
Both go through the existing alert channels. *New slice 7.*

**C. Providers as data, not code.** Vendor knowledge (a messaging provider's
acceptance response, its delivery-report call, its rate limits) keeps creeping into core
code. Make a **provider profile** a stored object: host, auth, rate limits shared
by every integration that calls it, and starting points for steps (a "was it
accepted?" check, an "ask delivery status" follow-up). The engine stays generic,
and adding a vendor is data. The Providers settings page and
`delivery-follow-up-presets.js` are the start of this. *Fits slice 3.*

**D. Event shape catalogue.** For each org and event type, keep the *shape* of
recent events (field paths and types, never values). Use it to:
- autocomplete `ctx.event…` paths in the script editor;
- warn at save time when a path a delivery depends on (a `relative` timing path,
  a lifecycle key) has not appeared in recent events, which is exactly the
  uncertainty a new tenant has before its first live event;
- show developers what an event looks like without exposing personal data.
*Fits slices 4–5.*

**E. A sample library for safe tests.** Testing a new tenant needed real-shaped events
without real people. Productise what worked: build test events from another org's
recent event *shape*, with every value synthetic or mapped, and a fail-closed scan
that refuses anything that looks like a phone number or e-mail. The recipient is
set to the tester's own number. "Send a test booking" then works for any org,
including through the real queue. *Fits slice 4.*

**F. Never send twice, explicitly.** "At most once" is currently implied by
setting retries to 0. Make it a delivery option (`sendPolicy: 'at-least-once' |
'at-most-once'`), and send an `Idempotency-Key` header derived from the delivery
ID to providers that honour it, so a retry after a lost response cannot become a
duplicate. *Fits slice 3.*

**G. Change safety for every config change.** The step migration's shadow mode
(run the new version beside the old one and compare outcomes) is the best
safety tool in the product, but only migrations use it. Offer it for any edit:
"save as a shadow version, compare for a day, then switch", with one-click
rollback to any earlier revision (`integration-revisions.js` already records them).
*New slice 7.*

**H. Promotion between environments.** Integrations move validation →
production by hand today, and they must land inactive with credentials re-entered,
because encryption keys differ per environment. Make **Promote** a feature: a diff
against what production has, credentials as placeholders to fill in, the copy
landing inactive, and an audit entry. *After slice 6.*

### 8.2 UI / UX

**I. "What happens next" preview.** Timing and lifecycle are hard to picture.
Under the delivery, show the plan for a sample event in plain words: *"Now:
message to +91…07. Tomorrow 20:17: 24-hour reminder. 17:17: 3-hour reminder.
Cancelled if ORDER_CANCELLED arrives for the same order."* It is
computed by the dry-run, so it is never a guess. *Fits slice 5.*

**J. Filters that can't hide answers.** A real case: a user filtered logs to
exclude Skipped, then could not find the delivery they had just received. Every
filtered list should say what is hidden ("Showing 3 · 12 skipped hidden · Show
all") in the results header, not only in the filter bar. *Fits slice 1.*

**K. Search by what people know.** The log search box accepts a phone number,
order ID, booking ID or name fragment and resolves it through the
subject view (A), instead of needing an integration and a date first.
*Fits slice 1.*

**L. Health in the integration list.** Each row shows last success, failure rate
over 24 hours and a small trend, with a "Needs attention" sort. Inactive and
never-fired integrations are visibly different from broken ones. *Fits slice 1.*

**M. Script editor that knows the event.** Autocomplete from the shape catalogue
(D), a sample-event picker beside the editor, the run result and logs inline,
and a diff against the last saved version. An optional "describe what you want"
assist drafts a step from the authoring guide, and the developer reviews and runs
it before saving. *Fits slice 5.*

**N. Inline warnings, never blocking gates.** Things the old readiness checklist
tried to catch (auth untested, a path never seen in real events, no recent events
for this trigger) appear as quiet warnings beside the field they concern. They
never block Create. *Fits slice 5.*

### 8.3 Where these land

| Slice | Adds |
|---|---|
| 1 — Trace | A subject view, J filter honesty, K search by known values, L list health |
| 3 — Contract | C provider profiles, F send policy and idempotency key |
| 4 — Dry-run | D shape catalogue (paths only), E sample library |
| 5 — Editor | I what-happens-next, M event-aware editor, N inline warnings |
| **7 — Watchfulness** (new) | B silence detection and auth canaries, G shadow versions and rollback for any change |
| After 6 | H promotion between environments |

---

## 9. Platform track: technology audit

An audit of the stack (November 2026) found the core choices sound: Node.js for
an I/O-bound gateway, MongoDB for nested and evolving configuration, a
checkpointed SQL queue reader, pluggable event sources, the isolated step
runtime, encrypted credentials, and strong test and deploy gates. No rewrite is
needed, and no part of the gateway needs another language: its time goes to
network and database waits, not CPU.

The runtime upgrade (current Node LTS, current MongoDB driver and server) is
already planned with the move to Docker and is not repeated here. The items below
are the rest. They run as a **platform track** beside slices 1–7, each is
independent, and none changes the core (0.1).

| # | Item | Today | Change | Priority |
|---|---|---|---|---|
| P1 | **One isolated script runtime** | Steps run in isolated child processes, but transformation scripts still run in Node's built-in `vm` (`utils/secure-vm.js`), which its own header says is not a security boundary. Each step run also starts a new process. | Run all user code in the isolated runtime, behind a pool of warm, reusable workers with per-run time and memory limits. Retire `secure-vm.js`. | high |
| P2 | **Split roles: API and workers** | The API and every worker share one process; some background jobs use in-process `node-cron` timers, and not every worker claims its work atomically. | One codebase with a role setting (`api`, `workers`, `all`). Every worker claims work atomically, so any number of instances can run without double processing. A prerequisite for running more than one container. | high |
| P3 | **Dedicated log and analytics store** | `execution_logs` in MongoDB serves trace, search and analytics at once: kept forever (its TTL was removed), about 40 indexes, a full-text index over large documents, documents grown by repeated `$push`, and dashboards that aggregate raw logs. | Move delivery logs and analytics to ClickHouse, with large bodies in a pluggable blob store. MongoDB keeps configuration and live state. Decision record in 9.1. | high **Implemented** (see [the store guide](../guides/clickhouse-log-store.md)). |
| P4 | **Encryption and index safety in the data layer** | Credential encryption and index-hint safety work by patching the MongoDB driver's `Collection` prototype. It is fragile: a deploy without the patch exposed ciphertext for about 64 hours, and a driver upgrade can break it. | Move both into the data-access layer, or use MongoDB's field-level encryption, as part of the driver upgrade. Keep the contract test that no read returns ciphertext. | medium |
| P5 | **Gradual TypeScript in the backend** | About 90,000 lines of untyped JavaScript. | Type-check the contracts first (integration, delivery, step, trace record), using JSDoc and `checkJs` where cheaper; write new modules in TypeScript. No big-bang conversion. | medium |
| P6 | **One frontend toolkit** | antd, Astryx, about 25 Radix packages, Tailwind helpers and StyleX; three animation libraries (Framer Motion, GSAP, Lenis); two date libraries (dayjs, date-fns); large-chunk build warnings. | Astryx as the component system with antd only behind its existing wrappers; one animation library; one date library; route-level code splitting until the large-chunk warning is gone. | medium |
| P7 | **One source repository** | The public repository and the private deployment branch are kept in step by copying files, so they drift. | The public repository is the source of truth; the private branch is a thin layer (tenant scripts, fixtures, deployment settings) that merges from it. | medium |
| P8 | **Fewer, lighter dependencies** | Three HTTP clients (axios, node-fetch, built-in fetch); a full headless Chromium (Puppeteer) inside the API server for dashboard capture. | One HTTP client (built-in `fetch` once on current Node); move dashboard capture to a separate job or service. | low |
| P9 | **Queue technology** | MongoDB collections with atomic claims serve as the work queue. | Keep it: it is correct at this scale. Revisit (change streams, or a dedicated queue) only if measured pick-up latency or throughput requires it. | watch |

**Order:** the runtime upgrade first, then P1 and P2 together (they share the
worker design), then P3 (it carries slice 1's trace and slice 7's watchers), then
P4, then P5 to P8 alongside feature work. P9 is a watch item, not work.

**Measure before optimising.** Add per-delivery timing (queue wait, script time,
network call, database writes) to the trace in slice 1. Any future performance
work, including moving a single CPU-heavy piece to a native module or another
language, starts from those numbers. P1's move of transformation scripts out of
`secure-vm` and into the isolated runtime must not measurably regress per-delivery
script latency; that is an acceptance gate for P1, measured with the same timing.

> Packaging, the bundled databases, backups, restore, upgrades, keys and the settings page are specified in
> [deployment-and-data-protection.md](./deployment-and-data-protection.md). It is the authority for how ClickHouse and MongoDB are
> run and protected; this section only decides what each store holds.

### 9.1 Decision record: the log and analytics store

**Decision.** MongoDB remains the source of truth for configuration, live
operational state, and `execution_logs`. ClickHouse is an optional analytics
copy used for supported trace, health, and summary reads. The copy is populated
by one background MongoDB shipper, never by hooks in individual delivery
writers. A future blob-store interface for large bodies remains a separate
design item; this implementation stores the already-redacted Mongo payloads as
JSON text with a shorter ClickHouse TTL.

**Why not keep everything in MongoDB.** Logs are append-heavy, mostly read in
time ranges and by key, and aggregated constantly. MongoDB can do it only with
many indexes, which slow every write and compete for memory, and with rollups
maintained by hand. The collection is unbounded today, so it gets slower as it
grows.

**Why ClickHouse.**
- Built for exactly this shape: append-only events, time ranges, aggregations.
  Columnar compression typically stores logs at a fraction of their JSON size, so
  long retention is cheap.
- One store covers all three jobs: trace by ID, search by key, and analytics
  through materialised views. No hand-written rollups.
- Retention is a TTL per table, so trace detail and summaries can expire on
  different schedules.
- Open source (Apache 2.0), a single container in Docker Compose, and available
  as a managed service if hosting changes.

**Cost and licence.**
- ClickHouse server is open source under Apache 2.0: free to self-host, including
  commercial use, and safe to ship in this repository's Docker Compose file.
  Everything this design uses (MergeTree tables, per-table TTL, materialised
  views, compression, replication) is in the open-source server.
- ClickHouse Cloud, the vendor's hosted service, is paid and optional.
- Running cost is the host only: one container with about 4 GB of RAM covers
  current volume; compression keeps disk use low.
- The blob store is free as well: local disk by default, any S3-compatible
  service optionally.

**Alternatives considered.**
| Option | Why not |
|---|---|
| MongoDB, restructured (split collections, fewer indexes, counters) | Workable, but every new view needs another index or rollup; the scaling ceiling stays |
| PostgreSQL + TimescaleDB | Good, but weaker compression and slower wide aggregations at high volume |
| OpenSearch / Elasticsearch | Heavy to run (JVM, cluster tuning); full-text search is not the main need |
| Loki | Built for text log lines, not structured events and analytics |

**What moves and what stays.**
| Data | Store |
|---|---|
| Integrations, steps, users, orgs, credentials, settings | MongoDB |
| Live state: scheduled deliveries, claims, dead-letter queue, checkpoints | MongoDB (needs atomic updates) |
| Entity cross-references and the correlation index (1.5) | MongoDB (read by later deliveries and callbacks) |
| Canonical delivery logs and live state | MongoDB `execution_logs` |
| Versioned trace, health, and summary projection | ClickHouse `delivery_logs` |
| Retry-attempt details | MongoDB `delivery_attempts` and ClickHouse `delivery_attempts` |
| MongoDB configuration, users, orgs, credentials and settings | MongoDB |

**Shape (sketch).**
- `delivery_events`: append-only, one row per thing that happened (scheduled,
  step run, HTTP call, response, retry, cancelled, moved, follow-up result). Holds
  org, delivery, integration, attempt, step, hook, status, HTTP status, duration,
  subject keys, error and time. Ordered by org, integration and time, with skip
  indexes on delivery ID and subject keys, so "everything for one delivery" and
  "everything for one order" are fast.
- `delivery_bodies`: request and response bodies and script logs, masked and
  redacted (2.4) before they are written, with a shorter TTL.
- `delivery_latest`: the current status of each delivery, kept by a
  replacing table, for lists and filters.
- `delivery_stats_hourly`: a materialised view of counts and latency percentiles
  per org, integration and status, for dashboards and the silence watcher (8.1 B).

**Retention defaults (configurable per org).**
- Events and summaries: 13 months.
- Bodies and script logs: 30 days.
- Hourly statistics: kept indefinitely.
If "keep forever" was an audit requirement, it applies to events and summaries,
which are cheap once compressed.

**Write path.** A single leased background worker tails `execution_logs` and
`delivery_attempts`. Replica-set deployments use MongoDB change streams with
full-document lookup and persisted resume tokens. Standalone deployments use a
polling fallback ordered by `(updatedAt, _id)`; log writers and maintenance jobs
therefore update `updatedAt`. Each bounded batch is written to ClickHouse before
the Mongo checkpoint advances. On ClickHouse failure the worker stops pulling,
backs off up to 60 seconds, and replays after recovery. There is no separate
outbox: MongoDB already stores the source rows. Change-stream deletes are
ignored; ClickHouse TTL controls analytics retention. Versioned rows are
deduplicated by explicit `argMax` queries, without `FINAL`.

**Migration.**
1. Keep reads on MongoDB and start the ClickHouse shipper behind
   `LOGS_STORE=mongo`.
2. Backfill `execution_logs` and `delivery_attempts` with the shared mapping.
3. Compare per-day/per-status counts and sampled full traces, then enable the
   ClickHouse summary/read paths.
4. Keep MongoDB authoritative. Rollback is the reversible `LOGS_STORE=mongo`
   switch; the source collections are not deleted or retired by this change.

**Fits the design rules (0.1).** The log store sits behind the trace read model
(4.3) and a writer interface, so the core does not depend on which database holds
logs. Delivery code never queries or writes ClickHouse directly.

---

## 10. Use-case catalogue

Every realistic integration need should be expressible with the model, either
directly or as a documented pattern. This catalogue is the test: a need that fits
nothing here is a design gap to close **before** the core is frozen (0.1), not a
patch after. Examples are written generically; each has real equivalents in
current tenants.

### 10.1 Covered by the model

| # | Use case | How it is handled |
|---|---|---|
| U1 | Send each event to a partner in its format | One delivery; a `before_send` script maps the payload |
| U2 | Send one event to several partners | Several deliveries on one integration |
| U3 | Send only when a condition holds | `before_send`: `if (…) return skip('reason')` |
| U4 | Reminder a fixed time before a date in the event | `timing.relative` |
| U5 | Cancel or move pending sends when a later event arrives | `lifecycle` rules |
| U6 | Translate codes between systems | `lookup(value, type)` against maintained lookup tables |
| U7 | Fetch extra data before sending (a document URL, a profile) | `before_send` step calling `http.*`, handing `data` to the send |
| U8 | Attach a file or document | `http.getBuffer` in a step; large bodies go to the blob store (9.1) |
| U9 | Check the partner really accepted it | `after_response` step: `fail()` when the answer means it did not |
| U10 | Ask the partner later whether it was delivered or processed | `after_delivery` follow-up on a schedule |
| U11 | Partner returns 202 and a job ID, then finishes later | Keep the job ID (1.5); `after_delivery` polls until done |
| U12 | Remember the partner's ID for a record and use it on later messages | Entity cross-reference with `requires … whenMissing: 'wait'` (1.5) |
| U13 | Partner calls back with a status update | Indexed kept value; the callback is matched to the original delivery (1.5) |
| U14 | Never send the same thing twice | `sendPolicy: 'at-most-once'` and an idempotency key (8.1 F) |
| U15 | Partner is down or rate-limits | Retries with backoff that respect `Retry-After`; circuit breaker; per-partner limits (4.5); dead-letter queue and bulk replay |
| U16 | Alert someone when a delivery finally fails | `on_failure` step (notify, record) |
| U17 | Different settings per environment (sandbox vs live URL and credentials) | Variables (`ctx.vars`) and credential references per environment; promotion (8.1 H) |

### 10.2 Patterns (no new feature, documented recipe)

| # | Use case | Recipe |
|---|---|---|
| P-a | **Debounce**: an entity changes five times in a minute, send only the latest | `timing.relative` or `at` a short delay (for example 2 minutes) plus a `lifecycle` rule `replace` on the same event type and entity key |
| P-b | **Opt-out and suppression**: never message someone who said stop | Capture the opt-out as an entity reference (namespace `consent`) from the inbound message; every messaging delivery's `before_send` checks `ctx.refs.consent` and skips |
| P-c | **Compensation**: created at partner A, B failed, undo A | Keep A's ID (1.5); B's `on_failure` step calls A's cancel API with it |
| P-d | **Partial success in a bulk response** | `after_response` reads the per-item results, keeps each partner ID against its entity, and fails only the items that failed |
| P-e | **Different message per tenant from one design** | One template, linked per tenant, with tenant values in variables (10.3) |

### 10.3 Gaps closed by this review (classified before the freeze)

These five must be marked *core* or *extension* before the core is frozen (0.1.1):
freezing a core that still contains unbuilt machinery defeats the freeze. Default
classification, to be confirmed per item during slice 3: per-entity ordering and
send windows are **core** (current production needs them); batch, `emit` chaining
and template-linked rollout are **extensions** that land through the existing
extension points and may be added after the freeze without another overhaul.

1. **Per-entity ordering** (`ordering: 'per-entity'`) — core. Partners often reject an
   update that arrives before its create. With per-entity ordering, deliveries
   for the same entity and target are sent one at a time, in event order; the
   next waits until the previous is settled (sent, finally failed, or cancelled).
   `onBlocked: 'hold' | 'continue'` decides whether a final failure stops the
   entity's queue until someone acts, or lets the next one through. The hold is
   visible in the trace and in a "Blocked" list.
2. **Batch delivery** (`timing.mode: 'batch'`) — extension. Some partners want one request per
   minute or per hundred records. Deliveries are collected per partner (or per
   entity) and sent as one request when `maxItems` or `maxWaitMs` is reached. The
   batch has its own trace, and each item keeps a link to its own delivery, so the
   per-delivery view still answers "was my record sent, and in which batch?".
3. **Send windows** (`timing.window`) — core. Messages to people often must not go out at
   night or on certain days. Outside the window a delivery is deferred to the
   next opening, in the configured time zone; `expireAfterMs` still applies, so a
   time-sensitive reminder that can no longer arrive in time is skipped, not sent
   late.
4. **Chaining with `emit`** — extension. A step can publish an internal event
   (`emit('RECORD_SYNCED', data)`) that other integrations subscribe to, for
   example "when the partner finishes the job, send the result to the second
   system". Events are org-scoped and recorded in the trace. To prevent loops and
   amplification (a real past incident), every emitted event carries its chain
   depth, emission stops past depth 5, and an emit is idempotent per delivery
   attempt.
5. **Template-linked integrations** — extension. Today many tenants run near-identical copies
   of the same integration, which drift. An integration created from a template
   stays linked to it: tenant-specific values live in variables, and a template
   change rolls out to every linked integration as a shadow version (8.1 G) that
   each tenant switches to after comparison. Unlinking is explicit and recorded.

### 10.4 Acceptance

- Every row of 10.1 and 10.2 has an example integration in the test suite that
  runs end to end against a stub partner, so a change that breaks a use case fails
  the build.
- New use cases are added to this catalogue first. If one needs a core change,
  it goes through a schema version bump and an explicit migration (0.1, 5).
