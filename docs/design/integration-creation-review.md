# Integration creation: why it feels uncomfortable, and how to make it robust

> **Superseded** by [integration-platform-overhaul.md](integration-platform-overhaul.md) §3.1 — the create screen is now the one-document step editor. Kept for the measured findings (§2, §5) that the overhaul reuses.

Measured against the running app (review fixture, `/integrations/new`) and the
code in `backend/src` and `frontend/src/features/integrations`. Every claim has
a file reference.

## 1. What the user actually does today

1. Opens `/integrations/new`. The first screen shows **18 inputs**, five of them
   required: Event Rule Name, Event Type, Target URL, HTTP Method, Entity Scope.
2. **Seven of the eight sections are disabled** until Basic Info is complete
   (`isTabComplete('configuration')` gates every other tab —
   `IntegrationSectionsContent.tsx`, `disabled: !configComplete`).
3. Fills the basics, optionally configures auth/reliability/transformation,
   then presses **"Review & Create"**.
4. A drawer opens with Configuration Details, a **Readiness Checklist**, and two
   competing primary actions: **Create Draft** and **Create & Activate Now**
   (`ReviewConfirmDrawer.tsx`).
5. Only then is the integration created; the user is sent back to `/integrations`
   with a toast.

## 2. The five reasons it feels uncomfortable

### 2.1 The readiness checklist reports false failures (defect)

`IntegrationDetailRoute.tsx:1193-1227` builds the checklist from watched form
values. Watched values are `undefined` until a field is touched, so with the
default `outgoingAuthType: 'NONE'` untouched, the review drawer says:

> Authentication configured — **Authentication method not selected**

and "Create & Activate Now" is disabled with *"Complete all readiness checks
first"*. The auth check is also not marked `advisory`, although `NONE` is a
valid, complete answer. A user who filled every required field is told they are
not ready. **This is the most likely single cause of the complaint.**

### 2.2 Sections are locked, not guided

Disabling seven tabs hides the shape of the task. Users cannot look ahead, fill
in their own order, or discover that Authentication is optional. "Disabled" also
reads as "not available" rather than "fill Basic Info first" — there is no
tooltip explaining the lock.

### 2.3 Three steps to create, two primary buttons

Fill → Review → choose Draft **or** Activate. Both drawer actions are primary
(`ReviewConfirmDrawer.tsx`); the design language asks for exactly one primary
action per view. The review step is mandatory, not opt-in.

### 2.4 Nothing is saved until the end

There is no autosave or local draft: `clearDraft()` only clears a *legacy* key
(`IntegrationDetailRoute.tsx:737`), yet the leave prompt says "Your draft will
be lost" (`:1071-1075`). A refresh, a misclick or a laptop sleeping loses the
whole form.

### 2.5 Errors are toasts, not field state

Submit runs an imperative chain of `messageApi.error(...)` checks
(`IntegrationDetailRoute.tsx:470-540`). The first failure wins, appears for a
few seconds, and is not anchored to a field or a section. Server errors arrive
the same way. There is no error summary linking to the offending section.

## 3. Backend: where it can be simplified

### 3.1 Required fields: 8 → 3

`routes/outbound-integrations.js:378-386` requires `name`, `eventType`,
`targetUrl`, `httpMethod`, `scope`, `outgoingAuthType`, `timeoutMs`,
`retryCount`. But `data/addIntegration` already defaults most of them
(`scope`, `outgoingAuthType`, `isActive`, `requestPolicy`, `deliveryMode`,
`transformationMode`), and the **inbound** create path requires only `name` and
`type` (`routes/integrations.js:269-272`).

Required should be: `name`, `eventType`, and (`targetUrl` or a non-empty
`actions` array). Everything else defaults.

### 3.2 `timeoutMs` / `retryCount` have no default in the data layer

`data/integrations.js` copies `payload.timeoutMs` and `payload.retryCount`
straight through. If a client (API, duplicate, import, MCP) omits them the stored
document has `undefined`. The inbound route defaults them (10000 ms / 3); the
data layer should too.

### 3.3 Three create contracts and three error envelopes

| Path | Required | Error shape |
|---|---|---|
| Outbound (`outbound-integrations.js`) | 8 fields | `{ error, code }` |
| Inbound (`integrations.js`) | `name`, `type` | `{ success: false, error }` |
| Scheduled (`scheduled-jobs.js`) | `name`, `schedule.type`, conditional `script` | `{ error }` |

One shared validator returning `{ error, code, fields: { path: message } }` would
let every client highlight the right input and would end the drift.

### 3.4 Client-supplied id is ignored

The save payload invents `id: wh_${Date.now()}`
(`routes/integrationDetail/utils/savePayload.ts:57`); the server ignores it and
lets Mongo assign `_id`. Either drop it from the payload or use it as an
idempotency key.

### 3.5 No idempotency, and side effects are not isolated

- Double submit / network retry creates two integrations. Only **inbound**
  checks for a duplicate (`type` per org, `integrations.js:523-536`); outbound
  allows identical duplicates silently.
- After the insert, `data/addIntegration` calls `captureRevision(...)`
  (`data/integrations.js:476`). If that throws, the client sees an error even
  though the document exists — the user retries and now has two rules.

Fix: accept an `Idempotency-Key` (or the client id) and return the existing
document on replay; isolate post-insert side effects so a revision-capture
failure cannot turn a successful create into an apparent failure.

### 3.6 Validation lives in three layers

`validateTargetUrl` in the route, lifecycle/condition validation inside
`data/addIntegration` (server errors), script validation in the route, and a
duplicate manual chain in the frontend. Consolidate into one validator used by
every create path so the API and the form agree on what "valid" means.

## 4. What I would change, in order

| Priority | Change | Where | Risk |
|---|---|---|---|
| **P0** | Readiness uses effective values (`watched ?? initialValues`); auth `NONE` counts as complete; required vs recommended rows are separate | `IntegrationDetailRoute.tsx:1193-1227`, `ReviewConfirmDrawer.tsx` | low |
| **P0** | Unlock sections; mark incomplete ones instead of disabling them; tooltip explains the order | `IntegrationSectionsContent.tsx` | low |
| **P0** | Autosave a local draft for create and restore it, with an explicit Discard | `IntegrationDetailRoute.tsx` | low |
| **P1** | Backend required fields 3 (not 8) + defaults for timeout/retry in the data layer | `outbound-integrations.js`, `data/integrations.js` | low |
| **P1** | One validator and one error envelope `{ error, code, fields }` across the three create paths | backend | medium |
| **P1** | Idempotency key + isolated post-insert side effects | backend | medium |
| **P2** | One primary action ("Create"); Draft as a secondary; review optional | footer + drawer | low |
| **P2** | Inline error summary with links to sections; toasts only for server errors | form | medium |
| **P2** | Template-first empty state for first-time users (Quick setup already exists) | templates route | low |

### Suggested first slice (a day)

1. Fix the readiness false negatives (P0, the actual complaint).
2. Unlock the sections and add the order hint.
3. Default `timeoutMs`/`retryCount` in the data layer and relax the outbound
   required list to the three real ones.

Those three changes remove the "I filled it all and it still says incomplete"
and "no field defaults" classes of friction without touching the data model.

## 5. UI/UX changes required (from the two screens)

Screens reviewed: `/integrations/new` (empty) and the "Final Step" drawer after
filling the required fields.

### 5.1 The review drawer's warning is visible to users

The drawer shows two amber rows:

- **Authentication configured — Authentication method not selected** (false: `NONE` is the default and valid)
- **Transformation configured — No transformation: the event payload is sent as-is** (advisory, but rendered amber like a defect)

Advisory rows must be neutral, not amber, and the auth row must read as complete
when it is `NONE`.

### 5.2 Draft is the default outcome

The drawer's footer primary button is **"Create Draft"**. The happy path —
creating an integration that works — is the secondary outcome. A first-time user
finishes the form and lands on an inactive rule.

Proposed: primary **"Create integration"** (active), secondary **"Save as draft"**.
Draft is a deliberate choice, not the default.

### 5.3 Two mode switches before any content

Above the first field sit **Layout: Classic | Steps** and **Delivery mode:
Single delivery | Multi-action**.

- Layout is a *display preference*, not a creation decision. Remove it from the
  create flow (or put it behind the overflow menu); it currently asks the user to
  choose how the form looks before they know what the form is.
- Delivery mode is a real decision but belongs after the basics, in plain words:
  "Send to one destination" / "Send to several destinations in order".

### 5.4 The status strip looks like a control

"Draft" and "Ready to activate" render as two large boxes side by side; the
green one looks like a call-to-action but is a status. Replace with one quiet
state in the footer ("Draft · not active") plus the primary action.

### 5.5 Eight locked or unlocked sections is the wrong shape for a first run

Seven greyed items tell a new user nothing about the work ahead. Two options:

1. **Wizard (recommended for create):** Basics → Destination → Review. Three
   screens, one decision each. The section navigator stays for editing.
2. **Unlocked document:** keep the navigator but mark incomplete sections with a
   neutral dot, never disable them.

### 5.6 Terminology drifts inside one flow

| Where | Says |
|---|---|
| Breadcrumb | Outbound **Integrations** |
| Page title | Create **Event Rule** |
| Review title | Final Step: Create **Event Rule** |
| Footer (edit) | Save Changes |

Pick one noun — **integration** — for the create/edit flow; keep "event rule"
only if it is a real domain distinction (it is not, from the UI's point of view).

### 5.7 Raw values in the summary

The review shows `INCLUDE_CHILDREN`, `*`, `30000ms`. Humanise: "Include child
entities", "All events", "30 s". The summary is the one place a user checks
their work; it should read like a sentence, not an enum.

### 5.8 Advanced fields on the first screen

`Excluded Child Entities` (optional, rarely used) and the entity tree expander
sit on the primary screen. Move them behind an "Advanced" disclosure; the first
screen should hold only what is required to create a working integration.

### 5.9 No error summary

On a failed submit the user gets one toast at a time. Add an inline summary above
the form after the first attempt — "3 fields need attention" with links to the
sections — and keep toasts for server failures only.

### 5.10 No template-first path

`/integrations/new` is a blank form. The product already has Quick setup cards
and a Templates page; first-time users should see "Start from a template" before
"Start from scratch". This is the cheapest fix for blank-page anxiety.

## 6. Target flow (proposal)

```
Integrations → New
┌──────────────────────────────────────────────┐
│ 1 Basics        name · event type · scope     │  ← required only
│ 2 Destination   URL · method · auth           │  ← auth NONE defaulted
│ 3 Review        humanised summary · Create     │  ← primary; Save as draft secondary
└──────────────────────────────────────────────┘
        Start from a template  ·  Advanced options
```

- One primary action per screen; back is always available.
- Draft autosaves after every step ("Saved just now").
- Everything else (reliability, transformation, follow-up, lifecycle) stays
  reachable from the edit view, not the create wizard.
