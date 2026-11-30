# Integration creation: a psychology-led rework

> **Superseded** by [integration-platform-overhaul.md](integration-platform-overhaul.md). The step-list model and “one primary action” survive there; the four-beat wizard and “collapse inbound/scheduled into one wizard” are dropped (inbound and scheduled keep their own models, §0). Kept as the psychology analysis.

Companion to [integration-creation-review.md](integration-creation-review.md)
(what is broken, with file references). This document is the *experience*: why
it feels the way it does, what the best products do, and a concrete model that
stays simple for one step and survives twenty.

## 1. The psychology of the current flow

| Force | What the UI does | Effect on the user |
|---|---|---|
| **Ambiguity aversion** | 7 of 8 sections are locked until Basics is complete; nothing says how much work remains | "I can't tell what this will take" → abandonment before starting |
| **Cognitive load** | 18 inputs, two mode switches, 8 nav items, jargon (`scope`, `retryCount`, `INCLUDE_CHILDREN`) | Working memory spent on the tool, not the task |
| **False feedback** | Readiness says *"Authentication method not selected"* when `NONE` is the default; two advisory rows painted amber | "I did it all and it still says I'm wrong" → learned helplessness |
| **Loss aversion** | No autosave; leaving warns "your draft will be lost" | Fear of losing work suppresses exploration |
| **Premature commitment** | Layout and delivery-mode choices before any content | The user commits to a mode before understanding the task |
| **Default bias** | The final primary button is "Create Draft" | Most users create an inactive integration and think it is live |
| **Peak–end rule** | The last screen is a modal with amber warnings and a draft default | The memory of the whole flow is "it complained at the end" |
| **Broken mental model** | Breadcrumb says Integrations, title says Event Rule; Create menu splits into three builders | The user must classify their intent before they can express it |

The complaint "it feels less comfortable" is the sum of these: the flow asks for
confidence up front, gives no safety net, and ends on a warning.

## 2. What the best products do

| Product | Pattern | What we borrow |
|---|---|---|
| **Zapier** | Sentence builder: *When this happens → do this*; steps are cards; "Publish" is explicit | Sentence framing, a growing step list, explicit publish |
| **IFTTT** | Two clauses, no jargon | Plain-language trigger and action |
| **Make / n8n** | Visual canvas for branching | Keep the canvas as the *advanced* view, never the default |
| **Stripe** | Progressive disclosure, inline validation, test mode, "you can change this later" | Defaults, inline errors, early testing |
| **Linear** | One-field creation; everything else defaults; refine later | Create fast, refine in place |
| **Notion / Figma** | Autosave with a quiet "Saved" state | No lost work, no save anxiety |
| **GitHub Actions / Vercel** | Template-first, then configure | Start from a starter workflow |
| **Shopify Flow** | Trigger → condition → action as a readable list | Conditions as steps, not as a separate concept |

Two lessons override the rest: **the first screen asks one question**, and
**nobody is ever told their work is lost**.

## 3. The model

An integration is a **pipeline**:

```
WHEN (1 trigger)  →  SHAPE (0..n transforms/filters)  →  WHERE (1..n destinations)  →  AFTER (optional)
```

Four beats, one question each:

1. **When?** — an event, an incoming request, or a schedule.
2. **Where?** — one destination: URL, method, auth (NONE by default).
3. **Steps** — the pipeline list; starts with the destination step; `+ Add step`
   for transform, filter, delay, second destination.
4. **Review** — a human sentence, a test, and **Create** (activate) with
   *Save as draft* secondary.

Create is a **draft from step 1**: the record exists after the first question,
inactive, and every later step patches it. Nothing can be lost, testing works
immediately, and "draft" becomes a real state instead of a final button.

### Two entries

```
New integration
├── Start from a template      ← default for first-time users (Quick setup, gallery)
└── Start from scratch         ← four beats
```

The Create menu's three entries (`New integration`, `New inbound integration`,
`New scheduled job`) collapse into one: the "When?" question routes to the right
builder. Direction stops being a classification the user must know.

## 4. The complexity ladder

The same screen shows more only when the user asks for it.

| Level | Visible | Typical user |
|---|---|---|
| **Simple** | name, when, URL, auth (none) | "POST my event somewhere" |
| **Standard** | + method, headers, transform, test | most production integrations |
| **Advanced** | + conditions, multiple steps, retries, lifecycle, signing | power users, existing edit view |

Rules:
- Nothing at an optional level blocks **Create**.
- Every advanced control is a disclosure inside the step it affects, never a
  separate locked section.
- `+ Add step` is the only way complexity grows; the step list is the map.

## 5. Interaction contract

1. **Autosave.** After the first answered question the integration is a draft;
   after that, changes save on blur with a quiet "Saved just now". Leaving never
   asks "discard?".
2. **One primary per screen.** Next → Create. Draft is always secondary.
3. **Test before commit.** Step 2 offers "Send a test"; the result renders
   inline (`202`, latency, first 200 chars), not in a modal.
4. **Honest progress.** A 4-step stepper, not 8 locked tabs. Progress reflects
   required work only.
5. **Errors are inline and listed.** On a failed Create: a short summary at the
   top with links to the field; toasts only for server failures.
6. **Copy rules.** Second person, verbs, no enums: "When an appointment is
   created, send it to Scheduling." `INCLUDE_CHILDREN` → "Include child entities".
7. **Reversibility.** "You can add steps and change any of this later." Drafts
   are deletable; activation is a toggle, not a second creation.
8. **Peak–end.** The last thing a user sees is a successful test and a created
   integration, not a checklist of warnings.

## 6. Genericity: the same wizard for every kind

| Integration kind | "When?" answer | Step 1 (destination) | Extra steps |
|---|---|---|---|
| Outbound event | event type (or `*`) | HTTP URL + auth | transform, condition, second destination, follow-up |
| Inbound request | incoming request | response behaviour | validate, transform, forward to provider |
| Scheduled | cron/interval | data source → destination | transform, condition |
| Multi-destination | event | first destination | more destinations in order |
| HL7/MLLP | event | MLLP host/port | ack, retry |

The pipeline is the same; only the trigger card and the destination card change.

## 7. Wireframes

### 7.1 Entry

```
┌ New integration ──────────────────────────────────────────────┐
│  Start with a template            or        Start from scratch │
│  ┌───────────────────────┐  ┌───────────────────────┐          │
│  │ Appointment webhook   │  │ CRM event receiver    │  …       │
│  │ Outbound · 1 step     │  │ Inbound · 2 steps     │          │
│  └───────────────────────┘  └───────────────────────┘          │
└───────────────────────────────────────────────────────────────┘
```

### 7.2 The four beats

```
① When ─────── ② Where ─────── ③ Steps ─────── ④ Review
```

**① When**

```
What should this integration be called?   [ Appointment → Scheduling    ]
When does it run?                          ( • ) An event happens
                                                 [ APPOINTMENT_CREATED ▾ ]
                                           (   ) An incoming request
                                           (   ) On a schedule
                                              [ every 15 minutes      ▾ ]
```

**② Where**

```
Where should it go?        [ https://scheduling.example.test/hooks/apts ]
                           Method [ POST ▾ ]   Add authentication ▸
                                                              [ Send a test ]
```

**③ Steps**

```
1  Send to Scheduling        POST · 200 OK · 184 ms        Edit   ⋯
2  Transform payload         Script                          Edit   ⋯
+  Add step ▸  Transform · Filter · Delay · Second destination · Follow-up
```

**④ Review**

```
When an appointment is created, send a POST to scheduling.example.test,
then transform the payload. Retries 3 times over 30 seconds.

[ Test again ]                     Save as draft        Create integration
```

## 8. What to remove

- The `Layout: Classic | Steps` switch (a display preference, not a decision).
- The section navigator's disabled state on create.
- The "Final Step" modal with two primary buttons and a draft default.
- Raw enum values in the summary.
- The three-entry Create menu, replaced by one entry and a "When?" question.

The canvas (Flow Builder) stays — as the place complex pipelines are inspected
and branched, opened *from* the step list, not as the way to create.

## 9. Implementation path

| Slice | Change | Frontend | Backend | Risk |
|---|---|---|---|---|
| **1** | Trust: readiness uses effective values; advisory neutral; Create = active, Draft secondary | review drawer + route | — | low |
| **2** | Draft-first creation: POST after "When?", PATCH per step, autosave | new wizard route | accept partial payloads, defaults, idempotency | medium |
| **3** | Wizard replaces the create view; edit keeps the document view; Create menu collapses | routes + sections reuse | route mapping for trigger kind | medium |
| **4** | Test-in-step and inline error summary | step 2 + form | reuse `POST /:id/test` | low |

**Slice 1 is a day and removes the complaint.** Slice 2 is the structural fix
(loss aversion and commitment anxiety disappear). Slice 3 is the IA change the
Create menu needs. Slice 4 is polish.

## 10. Acceptance criteria

- A user can create a working integration with **three answers**: name, when,
  where.
- No screen has more than one primary action.
- No optional item ever blocks Create.
- Leaving and returning never loses work; "Saved" appears within a second.
- A test can be sent before the integration is activated.
- The same flow accepts a 20-step pipeline without a different mental model.
- No enum, no `scope`, no "event rule" in the create path.
