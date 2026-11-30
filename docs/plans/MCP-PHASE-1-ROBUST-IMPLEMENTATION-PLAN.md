# MCP Phase 1 Robust Implementation Plan

Status: Proposed
Date: 2026-06-06
Owner: Unassigned
Scope: Practical Phase 1 plan for shipping a useful MCP server without breaking existing Integration Control Plane behavior.

## Summary

Phase 1 should focus on the team's immediate operational pain:

- "Why is org X failing?"
- "What changed?"
- "Show delivery logs and execution traces."
- "Check circuit breaker and source checkpoint state."
- "Retry or replay this failed delivery."
- "Reset this integration safely."
- "Help add/configure a known org integration using existing APIs."

This phase should not build the full Integration Workspace, deployment platform, rollback system, or flow-builder parity work. Those are still valid long-term product goals, but they are not required to deliver immediate MCP value.

The Phase 1 principle:

> Build a small, stable, API-backed MCP surface over existing operational capabilities. Make it read-only first, then add a handful of guarded mutation tools with audit logs and explicit reason fields.

## Non-Negotiables

- Do not break existing routes, UI flows, workers, or runtime behavior.
- Do not expose raw MongoDB, MySQL, or SSH through MCP.
- Do not let MCP bypass backend validation.
- Do not return raw secrets in MCP tool output.
- Do not mutate production-like state without audit.
- Do not introduce a large product model before the first useful MCP release.

## What We Should Build Before MCP

Only the foundation required to make Phase 1 safe and reliable.

### 1. Fix API And Documentation Drift

MCP tools need stable contracts. Before exposing tools, correct the mismatch between docs and routes or add explicit API contract docs for the real current behavior.

Known examples:

- DLQ docs mention paths such as `/api/v1/dlq/bulk-retry`, but code exposes `/api/v1/dlq/bulk/retry`.
- Event source docs describe generic `/:id` style APIs, while current routes are org-based.
- "Inbound integrations" and "event sources" are easy to confuse and should be clearly separated in docs.
- "Scheduled integrations" and "scheduled jobs" must be documented as separate runtime models.

Acceptance criteria:

- API docs match current route paths.
- Critical Phase 1 endpoints have documented request/response shapes.
- Terminology is consistent across docs, API names, and MCP tool descriptions.

### 2. Add Credential Placeholder API

Phase 1 does not need a full credential platform, but it does need safer handling than embedding fresh secrets in AI-generated config text.

Minimum scope:

- Create credential placeholders.
- Mark required credential fields as pending/provided/tested.
- Store secret values through a write-only endpoint.
- Return only masked values/status.
- Support validation and production environment labels, even if promotion is not implemented yet.

Recommended minimal APIs:

```http
POST /api/v1/credentials/placeholders
GET  /api/v1/credentials
GET  /api/v1/credentials/:id/status
POST /api/v1/credentials/:id/values
POST /api/v1/credentials/:id/test
```

Acceptance criteria:

- Secret values are never returned by GET endpoints.
- Credential create/update is audited.
- Existing integration auth config still works.
- New credential references can be adopted incrementally.

### 3. Add MCP-Grade Audit Logging

The app already has audit infrastructure in `backend/src/services/audit-logger.js` and helpers in `backend/src/middleware/audit.js`. Phase 1 should extend that rather than create a separate audit store.

Minimum scope:

- Add MCP/client metadata to audit records.
- Add an explicit "reason" field for mutating MCP actions.
- Add resource diff summaries where practical.
- Add redacted argument logging.
- Audit all MCP mutations.
- Optionally audit read-only MCP calls at lower detail for incident reconstruction.

Recommended model additions:

```json
{
  "source": "MCP",
  "clientName": "codex",
  "toolName": "retry_delivery",
  "reason": "Retry after vendor auth config was fixed",
  "environment": "validation",
  "redactedArguments": {},
  "resultSummary": {},
  "requestId": "...",
  "traceId": "..."
}
```

Acceptance criteria:

- Every MCP mutation writes an audit record.
- Audit failure does not break the main action, matching current audit behavior.
- Audit records are searchable in existing audit tooling.
- Sensitive fields are redacted before storage.

### 4. Add Unified Operational Test-Run Endpoint

Current testing is fragmented across outbound integration test, inbound integration test, scheduled job data-source test, schedule script test, transformation validation, replay, and DLQ retry.

Phase 1 does not need a full test-run platform. It needs one operational endpoint that can run common checks and return step-by-step results.

Recommended minimal API:

```http
POST /api/v1/ops/test-run
GET  /api/v1/ops/test-run/:id
```

Supported test types:

```text
INTEGRATION_HEALTH
TRANSFORM
OUTBOUND_DELIVERY_DRY_RUN
INBOUND_RUNTIME_DRY_RUN
EVENT_SOURCE_CONNECTION
SCHEDULED_JOB_DATASOURCE
SCHEDULE_SCRIPT
```

Example response:

```json
{
  "id": "test_run_123",
  "orgId": 10001,
  "status": "FAILED",
  "steps": [
    {
      "name": "load_integration",
      "status": "PASSED"
    },
    {
      "name": "transform",
      "status": "PASSED"
    },
    {
      "name": "destination_auth",
      "status": "FAILED",
      "error": {
        "message": "401 Unauthorized from vendor API"
      }
    }
  ]
}
```

Acceptance criteria:

- Existing test endpoints continue to work.
- The unified endpoint reuses existing services.
- Results include step names, status, duration, and useful error context.
- Payloads and headers are redacted.

## Phase 1 MCP Scope

### MCP Tools: Read-Only First

Ship read-only MCP tools first and verify they do not affect runtime.

Recommended read-only tools:

```text
get_org_health
diagnose_org_failures
get_integration_status
search_delivery_logs
get_execution_trace
search_event_audit
get_dlq_summary
get_event_source_status
get_system_status
get_recent_system_logs
```

These tools should answer the most common question:

```text
"Why is org 10001 failing right now?"
```

The tool should gather:

- org summary
- active integrations
- recent failed delivery logs
- execution traces for top failures
- DLQ counts
- event audit status
- event source status/checkpoints
- circuit breaker state
- worker/system health
- recent relevant system logs

### MCP Tools: Guarded Ops

After read-only tools are verified, add a small number of mutation tools.

Recommended mutation tools:

```text
retry_delivery
bulk_retry_deliveries
replay_delivery_log
reset_circuit_breaker
cleanup_stuck_retrying_logs
push_test_event
test_integration
create_or_update_known_integration
```

Each mutation tool requires:

- authenticated actor
- orgId
- reason
- audit record
- result summary
- redacted arguments
- clear success/failure response

Production-like destructive operations are out of Phase 1:

- raw DB update
- raw checkpoint reset without a dedicated API
- deleting logs
- deleting DLQ entries in bulk
- deployment automation
- SSH restart
- user/role/API key mutation

## Exact Phase 1 Backend API Work

### 1. Add `/api/v1/ops/integration-status`

Purpose:

Return one integration's operational state in one call.

Include:

- integration summary
- active/inactive state
- direction
- event type
- target URL host only, not full secret-bearing URL if applicable
- circuit breaker state
- recent delivery counts
- recent failures
- DLQ summary
- last success
- last failure
- source/event context if available

Recommended route:

```http
GET /api/v1/ops/integration-status/:integrationId?orgId=10001
```

Dependencies:

- `backend/src/data/integrations.js`
- `backend/src/data/delivery.js`
- `backend/src/data/logs.js`
- `backend/src/data/dlq.js`

### 2. Add `/api/v1/ops/org-diagnosis`

Purpose:

Return an aggregated diagnosis payload for an org.

Recommended route:

```http
GET /api/v1/ops/org-diagnosis?orgId=10001&windowMinutes=60
```

Include:

- failed integrations
- error categories
- top failing event types
- DLQ summary
- event source status
- worker/system status
- circuit breaker states for failing integrations
- recent system log highlights
- likely root causes

This can be mostly deterministic in Phase 1. AI summarization can be optional.

### 3. Add `/api/v1/ops/circuit-breaker/:integrationId/reset`

Purpose:

Expose a safe circuit reset API instead of requiring direct DB access.

Recommended route:

```http
POST /api/v1/ops/circuit-breaker/:integrationId/reset
```

Body:

```json
{
  "orgId": 10001,
  "reason": "Vendor endpoint fixed; allow deliveries again"
}
```

Implementation:

- Verify integration belongs to org.
- Set `circuitState` to `CLOSED`.
- Set `consecutiveFailures` to `0`.
- Clear `circuitOpenedAt`.
- Keep historical fields such as `lastCircuitError` unless explicitly deciding otherwise.
- Audit the action.

### 4. Add `/api/v1/ops/test-run`

Purpose:

Single operational testing surface for MCP.

Recommended route:

```http
POST /api/v1/ops/test-run
```

Body:

```json
{
  "orgId": 10001,
  "type": "INTEGRATION_HEALTH",
  "integrationId": "...",
  "payload": {},
  "reason": "Pre-retry validation"
}
```

Implementation:

- Reuse existing transformation, outbound test, inbound test, event-source test, and scheduled job test functions.
- Return a consistent step array.
- Store compact test run results if feasible.
- At minimum return response synchronously.

### 5. Add Credential Placeholder Routes

Purpose:

Allow MCP to identify and ask for credentials without exposing raw secrets.

Recommended route file:

```text
backend/src/routes/credentials.js
```

Recommended data file:

```text
backend/src/data/credentials.js
```

Start minimal:

- placeholder CRUD
- write-only secret values
- test credential
- masked reads

### 6. Add MCP Audit Helper

Purpose:

Avoid duplicating audit boilerplate in every MCP/ops route.

Recommended helper:

```text
backend/src/services/mcp-audit.js
```

Responsibilities:

- redact args
- normalize actor/client/tool metadata
- write audit log using existing `logAudit`
- never throw into main flow unless explicitly configured

## Exact Phase 1 MCP Server Work

### Server Shape

Build a small standalone MCP server that calls the backend API.

Recommended folder:

```text
mcp-server/
```

or:

```text
backend/src/mcp/
```

Standalone is cleaner, but backend-local is acceptable if faster.

Configuration:

```text
ICP_API_BASE_URL
ICP_API_KEY or user token flow
ICP_MCP_CLIENT_NAME
ICP_MCP_DEFAULT_ORG_ID optional
```

### Tool Set

Start with these 10 tools:

```text
diagnose_org_failures
get_integration_status
search_delivery_logs
get_execution_trace
search_event_audit
get_dlq_summary
get_event_source_status
get_system_status
retry_delivery
reset_circuit_breaker
```

Then add:

```text
test_integration
replay_delivery_log
cleanup_stuck_retrying_logs
push_test_event
create_or_update_known_integration
```

Do not add deployment tools in Phase 1.

## Task Breakdown

### Task 1: Correct API Docs For Phase 1 Surfaces

Description:

Update API documentation so the routes used by Phase 1 MCP match the actual backend.

Acceptance criteria:

- DLQ route docs match actual `/bulk/retry`, `/bulk/abandon`, `/bulk/delete` paths.
- Event source docs match org-based routes.
- Inbound runtime vs event source naming is clarified.
- Scheduled integrations vs scheduled jobs naming is clarified.

Verification:

- Manual route-doc comparison with `rg "router\\." backend/src/routes`.
- No code behavior changes.

Dependencies: None
Estimated scope: Small

### Task 2: Add Ops Route Skeleton

Description:

Add a new authenticated `/api/v1/ops` route for MCP-friendly operational endpoints.

Acceptance criteria:

- Route is mounted in `backend/src/index.js`.
- Route uses existing auth/RBAC patterns.
- No existing routes change.
- Health/read endpoint returns a basic response.

Verification:

- Backend tests pass.
- `GET /api/v1/ops/ping` or equivalent works with auth.

Dependencies: None
Estimated scope: Small

### Task 3: Implement Integration Status API

Description:

Create a single endpoint that returns integration operational status.

Acceptance criteria:

- Loads integration by ID and verifies org scope.
- Includes circuit state.
- Includes recent delivery counts/failures.
- Includes DLQ summary if available.
- Redacts sensitive fields.

Verification:

- Unit/integration tests for happy path, missing integration, wrong org, redaction.

Dependencies: Task 2
Estimated scope: Medium

### Task 4: Implement Org Diagnosis API

Description:

Create an aggregated diagnosis endpoint for an org and time window.

Acceptance criteria:

- Includes top failing integrations.
- Includes top error categories/event types.
- Includes DLQ summary.
- Includes event source/worker/system status.
- Includes deterministic likely cause hints.
- Does not require AI provider config.

Verification:

- Tests with mocked data.
- Manual call against local data if available.

Dependencies: Task 2, Task 3
Estimated scope: Medium

### Task 5: Implement Circuit Reset API

Description:

Expose a safe circuit reset endpoint.

Acceptance criteria:

- Requires integration edit/execute or ops permission.
- Requires `reason`.
- Verifies org scope.
- Resets only circuit fields.
- Writes audit record.
- Returns before/after circuit state.

Verification:

- Tests for auth, missing reason, wrong org, successful reset.

Dependencies: Task 2
Estimated scope: Small/Medium

### Task 6: Add MCP Audit Helper

Description:

Create a small helper for MCP/ops audit records.

Acceptance criteria:

- Supports client/tool/reason metadata.
- Redacts secrets/tokens/passwords/authorization headers.
- Uses existing audit logger.
- Never breaks the main action if audit write fails.

Verification:

- Unit tests for redaction and no-throw behavior.

Dependencies: None
Estimated scope: Small

### Task 7: Add Credential Placeholder API

Description:

Add minimal credential placeholder support.

Acceptance criteria:

- Can create placeholder.
- Can list masked credential records.
- Can write secret values without returning them.
- Can mark/test status.
- Audits create/update/test.

Verification:

- Tests for secret redaction and write-only behavior.

Dependencies: Task 6
Estimated scope: Medium

### Task 8: Add Unified Ops Test-Run Endpoint

Description:

Create a single endpoint that wraps existing test operations in a consistent response format.

Acceptance criteria:

- Supports at least `INTEGRATION_HEALTH`, `TRANSFORM`, and `EVENT_SOURCE_CONNECTION`.
- Returns ordered steps.
- Redacts payload/header secrets.
- Does not alter runtime state unless explicitly requested.

Verification:

- Tests for each supported test type.

Dependencies: Task 2, Task 6
Estimated scope: Medium

### Task 9: Build MCP Server Read-Only Tools

Description:

Implement MCP server with read-only tools over backend APIs.

Acceptance criteria:

- Tools call backend APIs, not databases.
- Tool errors are structured.
- Tool outputs are concise and redacted.
- Read-only tools do not mutate state.

Initial tools:

- `diagnose_org_failures`
- `get_integration_status`
- `search_delivery_logs`
- `get_execution_trace`
- `search_event_audit`
- `get_dlq_summary`
- `get_event_source_status`
- `get_system_status`

Verification:

- Local MCP client can call each tool.
- Backend audit/read logging behavior is as expected.

Dependencies: Tasks 3 and 4
Estimated scope: Medium

### Task 10: Add Guarded MCP Ops Tools

Description:

Add the first mutation tools after read-only tools are verified.

Acceptance criteria:

- `retry_delivery` requires reason and audits.
- `reset_circuit_breaker` requires reason and audits.
- Tool outputs include changed resource IDs and result state.
- No raw DB writes from MCP.

Verification:

- Tests for tool input validation.
- Backend audit record exists after tool call.

Dependencies: Tasks 5, 6, 9
Estimated scope: Medium

## Checkpoints

### Checkpoint A: Before MCP Server

Required:

- API docs drift fixed for Phase 1 routes.
- `/api/v1/ops` route exists.
- Integration status API works.
- Org diagnosis API works.
- MCP audit helper exists.
- Circuit reset API works and audits.
- Credential placeholder API exists.
- Ops test-run endpoint supports core test types.
- Backend tests pass.

### Checkpoint B: Read-Only MCP

Required:

- Read-only MCP tools can answer "why is org X failing?"
- No mutation tools enabled yet.
- Tool output redaction verified.
- Backend remains compatible with existing UI.

### Checkpoint C: Guarded Ops MCP

Required:

- Retry and circuit reset tools require reason.
- Every mutation writes audit.
- Tool failure does not leave partial state without clear result.
- Existing UI and workers still work.

## Safety Rules For Implementation

- Prefer additive routes and helpers.
- Do not rename existing endpoints in Phase 1.
- Do not change existing integration config schema unless optional/backward-compatible.
- Do not change worker behavior unless required for a Phase 1 endpoint.
- Use existing data-layer functions where possible.
- Add tests around every new route.
- Redact secrets in every MCP-facing response.
- Use org-scope checks on every endpoint.

## What Is Explicitly Deferred

These remain valid but are not Phase 1:

- Integration Workspace model.
- Integration Draft model.
- Full deployment/promotion/rollback APIs.
- Approval workflow.
- Flow builder parity.
- Full credential platform with versioning and rotation.
- Remote SSH/service restart.
- Automated production deploy.
- Raw database/admin console tools.

## Definition Of Done For Phase 1

Phase 1 is done when a team member can use MCP to:

1. Ask why an org is failing.
2. See failing integrations and error categories.
3. Inspect delivery logs and execution traces.
4. Inspect event audit and event source status.
5. Check circuit breaker state.
6. Run a safe integration health/test check.
7. Retry a failed delivery with a reason.
8. Reset a circuit breaker with a reason.
9. See every mutation in audit logs.
10. Continue using the existing web UI and workers with no behavior regression.

That is enough to make MCP useful immediately without turning it into an unsafe full-access production operator.
