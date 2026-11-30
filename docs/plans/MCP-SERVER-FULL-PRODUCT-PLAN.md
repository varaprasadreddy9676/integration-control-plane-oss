# MCP Server Full Product Plan

Status: Proposed
Date: 2026-06-06
Owner: Unassigned
Scope: Full product architecture for making Integration Control Plane usable through MCP clients such as Codex, Claude Desktop, Cursor, and similar tools.

## Executive Summary

Integration Control Plane should evolve into an MCP-native integration engineering and operations platform.

The current web application already manages outbound integrations, inbound runtime proxying, scheduled jobs, event sources, delivery logs, execution traces, DLQ, alerting, RBAC, and tenant governance. The next product step is not simply adding a few MCP tools over existing CRUD APIs. The product should let users perform the complete integration lifecycle from their MCP client:

```text
"Here are the vendor API docs. Check whether this integration is feasible.
Tell me what is required. Configure it. Test it. Deploy it. Then monitor and
fix failures if anything breaks."
```

The web application remains important, but its role shifts:

- MCP becomes the primary working interface for integration engineers and operators.
- The web app becomes the review, approval, audit, visualization, credential, and governance surface.
- The backend API becomes the only privileged execution surface.

MCP must not directly read or write MongoDB/MySQL and must not directly SSH into servers. All privileged actions should go through full-fledged Integration Control Plane APIs so that authorization, validation, audit logging, environment scoping, approvals, and rollback are enforced consistently.

## Product Definition

The complete product is:

> An MCP-native Integration Operations Platform where users can design, assess, configure, test, deploy, monitor, and repair inbound, outbound, delayed, condition-gated, and scheduled integrations directly from AI coding/work apps, backed by complete admin APIs and governed by permissions, audit logs, approvals, and environment controls.

The top-level user intents are:

- Can we build this integration?
- What information is missing?
- Create this integration.
- Configure this data source.
- Configure these outbound events.
- Configure this inbound webhook.
- Create a scheduled sync.
- Author the transform.
- Configure lookup tables.
- Test the integration.
- Run a production preflight.
- Deploy to production.
- Roll back this integration.
- Show what changed.
- Why is org X failing?
- Fix this failed delivery.
- Replay this event.
- Reset this circuit breaker.
- Show me logs and execution traces for this issue.

## Current Application Grounding

This plan is based on the actual current application, not a generic MCP concept.

### Existing Runtime Models

The application already supports several distinct runtime models.

#### Outbound Event Integrations

Flow:

```text
event source
  -> event-handler
  -> validation, dedupe, audit, checkpoint
  -> lifecycle invalidation
  -> condition hold/release/discard
  -> event-processor
  -> transformation and lookups
  -> delivery-engine
  -> HTTP, communication, or HL7 delivery
  -> logs, execution traces, DLQ, circuit breaker
```

Key implementation areas:

- `backend/src/processor/event-handler.js`
- `backend/src/processor/event-processor.js`
- `backend/src/processor/delivery-engine.js`
- `backend/src/data/integrations.js`
- `backend/src/data/logs.js`
- `backend/src/data/dlq.js`
- `backend/src/data/event-audit.js`

#### Inbound Runtime Integrations

Flow:

```text
public/authenticated inbound endpoint
  -> resolve org and active integration
  -> validate method/content type
  -> inbound auth
  -> request policy and rate limiting
  -> request transform and lookups
  -> upstream HTTP or communication delivery
  -> optional response transform
  -> execution logs and DLQ/replay metadata
```

Key implementation areas:

- `backend/src/routes/integrations.js`
- `backend/src/routes/inbound-runtime-public.js`
- `backend/src/services/request-policy.js`
- `backend/src/services/transformer.js`

#### Delayed And Recurring Outbound Delivery

Flow:

```text
trigger event
  -> transform payload
  -> scheduling script
  -> scheduled_integrations row
  -> scheduler worker
  -> delivery-engine
```

Supports:

- `DELAYED`
- `RECURRING`
- subject extraction
- lifecycle rules
- cancellation and reschedule by later events

Key implementation areas:

- `backend/src/services/scheduler.js`
- `backend/src/data/scheduled-integrations.js`
- `backend/src/processor/scheduler-worker.js`
- `docs/guides/OUTBOUND-LIFECYCLE.md`

#### Condition-Gated Outbound Delivery

Flow:

```text
initial event
  -> transform payload
  -> held_outbound_deliveries row
  -> later condition event
  -> release, schedule release, or discard
  -> delivery-engine
```

Supports:

- `WAIT_FOR_CONDITION`
- subject extraction
- rule conditions
- script or predicate matching
- release/discard behavior

Key implementation areas:

- `backend/src/data/held-outbound-deliveries.js`
- `backend/src/services/condition-config.js`
- `backend/src/services/condition-predicates.js`
- `backend/src/processor/event-handler.js`

#### Scheduled Jobs

Scheduled jobs are different from delayed outbound deliveries. They are cron/interval jobs that fetch data and then deliver it.

Flow:

```text
cron/interval schedule
  -> data source executor
  -> SQL, MongoDB, or API fetch
  -> transform fetched dataset
  -> deliver target request
  -> execution log
```

Key implementation areas:

- `backend/src/routes/scheduled-jobs.js`
- `backend/src/processor/scheduled-job-worker.js`
- `backend/src/services/data-source-executor.js`

#### Event Sources

Supported event source types:

- `mysql`
- `kafka`
- `http_push`
- `hl7_mllp`

Notes:

- MySQL, Kafka, and HL7 MLLP are real adapter paths.
- HTTP push is registered and accepted in config, but docs currently describe the full polling loop as Phase 2.
- Direct event push also exists through `/api/v1/events/push`.

Key implementation areas:

- `backend/src/routes/event-sources.js`
- `backend/src/processor/delivery-worker-manager.js`
- `backend/src/adapters/MysqlEventSource.js`
- `backend/src/adapters/KafkaEventSource.js`
- `backend/src/adapters/HttpPushAdapter.js`
- `backend/src/adapters/Hl7MllpEventSource.js`
- `docs/guides/EVENT-SOURCES.md`

### Existing Integration Object

The core `integration_configs` object is richer than a simple webhook config.

It already contains fields and concepts for:

- name
- type/eventType
- direction
- orgId and orgUnitRid
- entity/scope/inheritance
- excluded org units
- target URL
- HTTP method
- outbound auth type and config
- inbound auth type and config
- request policy
- rate limits
- request transformation
- response transformation
- lookup enrichment
- multi-actions
- communication actions
- HL7 MLLP actions
- resource type
- subject extraction
- lifecycle rules
- condition config
- delivery mode
- scheduling config
- retry count
- timeout
- signing secrets
- provider metadata
- version metadata
- active/inactive state

The MCP product must be able to create, patch, explain, validate, test, diff, and promote this full object.

### Built-In AI Boundary

The web application does not embed a model provider or expose a built-in AI
assistant. MCP clients may provide their own reasoning and call the gateway's
typed APIs. The gateway remains responsible for validation, permissions, audit,
tenant scope, secrets, testing, and runtime execution.

### Existing Web App Role

The frontend already includes:

- dashboard
- all integrations
- flow builder
- schedules
- scheduled jobs
- event catalog
- templates
- lookup tables
- delivery logs
- event audit
- alert center
- DLQ
- bulk operations
- system logs
- MCP server configuration
- org settings
- event source settings
- providers
- sender profiles
- user management
- org directory
- role management
- audit logs
- user activity
- storage and usage
- system status

Key implementation areas:

- `frontend/src/app/App.tsx`
- `frontend/src/features/integrations`
- `frontend/src/features/inbound-integrations`
- `frontend/src/features/flowBuilder`
- `frontend/src/features/logs`
- `frontend/src/features/events`
- `frontend/src/features/lookups`
- `frontend/src/features/scheduled-jobs`
The web app should remain the place where users inspect and approve visual state. The MCP server should operate through the same backend APIs, not bypass them.

## Architecture Decision

### Decision

Build the MCP server as an API-backed orchestration layer over Integration Control Plane APIs.

```text
Codex / Claude Desktop / Cursor / other MCP clients
        |
        | MCP protocol
        v
Integration MCP Server
        |
        | HTTPS + scoped auth
        v
Integration Control Plane API
        |
        +-- MongoDB
        +-- MySQL
        +-- Kafka
        +-- workers
        +-- external APIs
        +-- logs
        +-- AI providers
```

### Non-Decision

Do not build MCP as a direct database or SSH operator.

Avoid:

```text
MCP -> raw MongoDB updates
MCP -> raw MySQL queries
MCP -> raw SSH commands
MCP -> server file edits
```

Use:

```text
MCP -> typed API -> validated service operation -> audit log -> result
```

### Why

The backend API must remain the single place for:

- auth
- RBAC
- tenant scoping
- environment scoping
- input validation
- business rules
- audit logs
- dry runs
- approvals
- rollback
- safe retries
- secret masking
- operational limits

If MCP gets direct DB/SSH access, it becomes a remote root console with natural language in front of it. That is too much blast radius and duplicates business logic outside the app.

## Full Product Capabilities

### 1. MCP Identity And Session Model

The MCP server must authenticate the actual user or service identity, not just a shared global key.

Capabilities:

- Per-user MCP auth.
- Service account support for automation.
- Org-scoped and global sessions.
- Environment-scoped sessions.
- Tool-level authorization.
- Permission checks aligned with existing RBAC.
- Session audit trail.
- Optional short-lived tokens for MCP clients.

Required concepts:

```text
MCP Session
  - actorUserId
  - actorEmail
  - role
  - orgId
  - environment
  - clientName
  - createdAt
  - expiresAt
  - allowedTools
  - approvalPolicy
```

Recommended APIs:

```http
POST /api/v1/mcp/sessions
GET  /api/v1/mcp/sessions/current
POST /api/v1/mcp/sessions/refresh
POST /api/v1/mcp/sessions/revoke
GET  /api/v1/mcp/tools
```

### 2. Integration Workspace

Add a first-class workspace object for MCP-driven integration creation.

This is the missing product backbone. Today, integration creation happens directly through configs and UI forms. MCP needs a durable workspace that captures the whole lifecycle.

An Integration Workspace should contain:

- user request
- uploaded docs
- extracted docs
- feasibility analysis
- missing requirements
- generated integration plan
- draft integration configs
- draft scheduled job configs
- draft event source configs
- generated transforms
- generated lookup table plans
- credential placeholders
- test runs
- approvals
- deployment records
- operation history

Example model:

```json
{
  "id": "workspace_123",
  "orgId": 783,
  "environment": "validation",
  "status": "PLANNING",
  "title": "Vendor X appointment integration",
  "request": {
    "description": "Build outbound appointment created integration",
    "requestedBy": "user@example.com"
  },
  "documents": [],
  "analysis": null,
  "plan": null,
  "drafts": {
    "integrations": [],
    "scheduledJobs": [],
    "eventSources": [],
    "lookupTables": []
  },
  "credentials": [],
  "testRuns": [],
  "approvals": [],
  "deployments": [],
  "createdAt": "...",
  "updatedAt": "..."
}
```

Recommended APIs:

```http
POST   /api/v1/integration-workspaces
GET    /api/v1/integration-workspaces
GET    /api/v1/integration-workspaces/:id
PATCH  /api/v1/integration-workspaces/:id
DELETE /api/v1/integration-workspaces/:id

POST   /api/v1/integration-workspaces/:id/documents
POST   /api/v1/integration-workspaces/:id/analyze
POST   /api/v1/integration-workspaces/:id/plan
POST   /api/v1/integration-workspaces/:id/drafts
POST   /api/v1/integration-workspaces/:id/test-runs
POST   /api/v1/integration-workspaces/:id/submit-for-approval
POST   /api/v1/integration-workspaces/:id/deploy
```

MCP tools:

```text
create_integration_workspace
list_integration_workspaces
get_integration_workspace
upload_integration_document
analyze_integration_workspace
generate_integration_plan
generate_integration_drafts
summarize_workspace_status
```

### 3. Document Intake And Extraction

Users should upload:

- OpenAPI specs
- Swagger JSON/YAML
- Postman collections
- PDF docs
- markdown docs
- text docs
- HTML docs
- API screenshots
- sample requests
- sample responses
- vendor auth notes
- webhook docs
- rate limit docs

The system should parse documents before inference whenever possible.

Supported extraction paths:

- OpenAPI parser.
- Postman parser.
- Static markdown/text parser.
- PDF text extraction.
- Static HTML extraction.
- Screenshot OCR later if needed.
- JS-rendered docs ingestion later through a browser runtime.

Extracted document model:

```json
{
  "id": "doc_123",
  "workspaceId": "workspace_123",
  "sourceType": "OPENAPI",
  "fileName": "vendor-openapi.yaml",
  "contentHash": "...",
  "sections": [
    {
      "id": "section_auth",
      "title": "Authentication",
      "text": "...",
      "citations": []
    }
  ],
  "detected": {
    "baseUrls": [],
    "authSchemes": [],
    "endpoints": [],
    "schemas": [],
    "webhooks": [],
    "rateLimits": []
  }
}
```

Recommended APIs:

```http
POST /api/v1/integration-documents
GET  /api/v1/integration-documents/:id
POST /api/v1/integration-documents/:id/extract
GET  /api/v1/integration-documents/:id/extraction
```

MCP tools:

```text
upload_api_document
extract_api_document
list_document_endpoints
list_document_schemas
summarize_api_document
```

### 4. Feasibility Engine

The feasibility engine should answer whether an integration can be built using existing gateway capabilities.

It should classify:

- inbound runtime proxy
- outbound event delivery
- delayed outbound delivery
- recurring outbound delivery
- condition-gated outbound delivery
- scheduled data sync job
- communication delivery
- HL7 MLLP inbound/outbound
- multi-action integration
- lookup-heavy integration
- custom transform-heavy integration
- unsupported integration

It should detect:

- required credentials
- required environment values
- source events
- required data source
- target endpoints
- required request schemas
- required response schemas
- webhook receiver requirements
- polling requirements
- schedule requirements
- pagination
- idempotency behavior
- rate limit behavior
- retry policy
- signing or HMAC behavior
- lookup table requirements
- missing source fields
- missing vendor information
- operational risks

Example feasibility output:

```json
{
  "feasible": true,
  "confidence": 82,
  "integrationTypes": ["OUTBOUND_EVENT", "SCHEDULED_JOB"],
  "requiredGatewayCapabilities": [
    "SCRIPT_TRANSFORM",
    "CUSTOM_HEADERS_AUTH",
    "LOOKUP_TABLES",
    "SCHEDULED_JOB_API_SOURCE"
  ],
  "requiredSourceEvents": ["APPOINTMENT_CREATED", "APPOINTMENT_UPDATED"],
  "requiredCredentials": [
    {
      "key": "vendorApiKey",
      "label": "Vendor API key",
      "required": true,
      "environments": ["validation", "production"]
    }
  ],
  "requiredLookups": [
    {
      "type": "SERVICE_CODE_MAPPING",
      "source": "Internal service code",
      "target": "Vendor service code"
    }
  ],
  "missingInformation": [
    "Production base URL",
    "Rate limit details",
    "Sandbox credentials"
  ],
  "risks": [
    "Vendor docs do not describe idempotency keys"
  ],
  "recommendedNextSteps": [
    "Ask vendor for sandbox base URL",
    "Create service code lookup table",
    "Test auth before generating final transform"
  ]
}
```

Recommended APIs:

```http
POST /api/v1/integration-workspaces/:id/feasibility
GET  /api/v1/integration-workspaces/:id/feasibility
```

MCP tools:

```text
check_integration_feasibility
explain_feasibility_result
identify_missing_integration_requirements
compare_docs_to_gateway_capabilities
```

### 5. Integration Planning

The planner should convert feasibility into an implementation plan.

The plan should include:

- integration type
- architecture diagram text
- required configs
- required API endpoints
- event source requirements
- event catalog requirements
- transform requirements
- lookup table requirements
- credential requirements
- testing plan
- deployment plan
- rollback plan
- monitoring plan
- known risks

Plan sections:

```text
1. Summary
2. Integration Type
3. Required Inputs
4. Source/Event Configuration
5. Destination Configuration
6. Auth And Credentials
7. Transform Design
8. Lookup Table Design
9. Lifecycle/Condition Rules
10. Test Strategy
11. Deployment Strategy
12. Monitoring And Repair Strategy
13. Risks And Assumptions
```

MCP tools:

```text
generate_integration_plan
revise_integration_plan
get_plan_missing_inputs
approve_plan_for_draft_generation
```

### 6. Draft Generation

The system should generate draft configs, not immediately mutate production runtime.

Draft types:

- outbound integration draft
- inbound integration draft
- condition-gated integration draft
- delayed/recurring integration draft
- scheduled job draft
- event source draft
- event catalog draft
- lookup table draft
- provider draft
- sender profile draft
- transform draft

Draft state:

```text
DRAFT -> READY_FOR_TEST -> TESTED -> READY_FOR_APPROVAL -> APPROVED -> DEPLOYED
```

Recommended APIs:

```http
POST /api/v1/integration-workspaces/:id/drafts/generate
GET  /api/v1/integration-workspaces/:id/drafts
GET  /api/v1/integration-drafts/:id
PATCH /api/v1/integration-drafts/:id
POST /api/v1/integration-drafts/:id/validate
POST /api/v1/integration-drafts/:id/materialize
```

MCP tools:

```text
generate_integration_draft
get_integration_draft
patch_integration_draft
validate_integration_draft
explain_integration_draft
materialize_integration_draft
```

### 7. Credentials And Secrets

Credentials should be first-class records instead of raw auth config blobs embedded directly in generated MCP drafts.

Goals:

- The MCP workflow can identify required credentials.
- The MCP workflow can create placeholders.
- The user can securely provide secret values.
- The MCP server does not expose raw secrets back into model context.
- Runtime configs reference credentials by ID or alias.
- Credentials are environment-specific.
- Credentials can be validated and rotated.

Credential model:

```json
{
  "id": "cred_123",
  "orgId": 783,
  "environment": "validation",
  "provider": "Vendor X",
  "type": "API_KEY",
  "name": "Vendor X Sandbox API Key",
  "fields": [
    {
      "key": "apiKey",
      "secret": true,
      "status": "PENDING"
    }
  ],
  "validation": {
    "status": "UNTESTED",
    "lastTestedAt": null
  }
}
```

Recommended APIs:

```http
POST   /api/v1/credentials
GET    /api/v1/credentials
GET    /api/v1/credentials/:id
PATCH  /api/v1/credentials/:id
POST   /api/v1/credentials/:id/secret-values
POST   /api/v1/credentials/:id/test
POST   /api/v1/credentials/:id/rotate
DELETE /api/v1/credentials/:id
```

MCP tools:

```text
list_required_credentials
create_credential_placeholder
get_credential_status
validate_credentials
rotate_credential
```

Important behavior:

- Never return raw secret values in MCP tool output.
- Redact auth headers and tokens in logs by default.
- Production credential changes require approval.

### 8. Event Catalog And Source Setup

The MCP server should help users configure both event definitions and event origins.

Event catalog capabilities:

- list event types
- create event type
- update schema
- attach sample payload
- infer schema from sample event
- compare event payload to transform requirements
- detect missing source fields

Event source capabilities:

- configure MySQL event source
- configure Kafka event source
- configure HTTP push event source
- configure HL7 MLLP event source
- test source connection
- inspect source status
- inspect checkpoints
- trigger source sync where safe

MCP tools:

```text
list_event_types
get_event_type_schema
create_event_type
update_event_type_schema
infer_event_schema_from_payload
configure_event_source
test_event_source
get_event_source_status
get_source_checkpoints
```

### 9. Transform And Lookup Authoring

The MCP product should cover the full transform pipeline:

- generate script transform
- generate simple mapping
- explain existing transform
- fix transform error
- validate script syntax
- run script in test mode
- validate output against vendor schema
- detect missing source fields
- detect required lookup tables
- generate lookup table definitions
- generate lookup import templates
- test lookups against sample payloads

Current transform runtime supports:

- `SIMPLE` mapping
- `SCRIPT` mode
- `skip(reason, details)`
- `lookup(value, type)`
- HTTP helper inside scripts
- HL7 helper
- response transforms
- lookup enrichment after transform

MCP tools:

```text
generate_transform
explain_transform
fix_transform
test_transform
validate_transform_output
suggest_field_mappings
detect_required_lookups
create_lookup_table_draft
generate_lookup_import_template
test_lookup_mapping
```

Recommended API additions:

```http
POST /api/v1/transforms/generate
POST /api/v1/transforms/explain
POST /api/v1/transforms/test
POST /api/v1/transforms/validate-output
POST /api/v1/lookups/drafts
POST /api/v1/lookups/drafts/:id/import-template
```

### 10. Inbound Integration Builder

Inbound integration MCP support should cover:

- public runtime endpoint creation
- integration type/path naming
- inbound auth
- HMAC verification
- API key/bearer/basic auth
- request policy
- source IP allowlist
- browser origin allowlist
- rate limit
- request transformation
- upstream target call
- response streaming
- response transformation
- communication action delivery
- curl generation
- webhook test payload
- replay inbound runtime failure

MCP tools:

```text
create_inbound_integration
configure_inbound_auth
configure_inbound_request_policy
generate_inbound_webhook_url
generate_inbound_curl
test_inbound_integration
debug_inbound_failure
replay_inbound_request
```

### 11. Outbound Event Integration Builder

Outbound integration MCP support should cover:

- event type selection
- target endpoint config
- auth config
- transform
- lookup config
- multi-action config
- communication actions
- HL7 MLLP actions
- signing
- retry policy
- timeout
- rate limits
- circuit breaker settings
- delivery mode
- test delivery
- cURL generation

MCP tools:

```text
create_outbound_integration
configure_outbound_events
configure_outbound_target
configure_outbound_auth
configure_multi_action_delivery
configure_webhook_signing
test_outbound_delivery
generate_outbound_curl
```

### 12. Delayed, Recurring, And Condition-Gated Builder

MCP should understand the existing lifecycle system, not generate deprecated cancellation patterns.

Capabilities:

- configure `DELAYED`
- configure `RECURRING`
- generate scheduling script
- preview schedule
- configure subject extraction
- configure lifecycle rules
- preview cancellation/reschedule impact
- configure `WAIT_FOR_CONDITION`
- configure condition rules
- preview hold/release/discard behavior

MCP tools:

```text
configure_delayed_delivery
configure_recurring_delivery
generate_scheduling_script
test_scheduling_script
configure_subject_extraction
preview_subject_extraction
configure_lifecycle_rules
preview_lifecycle_cancellation
configure_condition_gated_delivery
preview_condition_rules
```

### 13. Scheduled Job Builder

Scheduled jobs are distinct from event-triggered outbound integrations.

Capabilities:

- create cron job
- create interval job
- configure SQL data source
- configure MongoDB data source
- configure API data source
- test data source
- preview fetched rows
- transform dataset
- deliver to target endpoint
- inspect job logs
- manually execute job

MCP tools:

```text
create_scheduled_job
configure_job_schedule
configure_job_data_source
test_job_data_source
preview_scheduled_job_data
generate_job_transform
test_scheduled_job
execute_scheduled_job_now
get_scheduled_job_logs
debug_scheduled_job_failure
```

### 14. Testing And Simulation

Testing must be product-grade because users will trust the MCP to build integrations without opening the app.

Test types:

- auth connection test
- event source connection test
- destination connection test
- transform unit test
- lookup test
- scheduling script test
- inbound runtime test
- outbound delivery dry-run
- full integration dry-run
- replay historical event
- validation environment replay
- production preflight

Test run model:

```json
{
  "id": "test_run_123",
  "workspaceId": "workspace_123",
  "orgId": 783,
  "environment": "validation",
  "type": "FULL_DRY_RUN",
  "status": "PASSED",
  "steps": [
    {
      "name": "auth",
      "status": "PASSED",
      "durationMs": 324
    },
    {
      "name": "transform",
      "status": "PASSED",
      "durationMs": 18
    },
    {
      "name": "delivery",
      "status": "PASSED",
      "durationMs": 822
    }
  ],
  "artifacts": {
    "inputPayload": {},
    "transformedPayload": {},
    "response": {}
  }
}
```

Recommended APIs:

```http
POST /api/v1/test-runs
GET  /api/v1/test-runs/:id
POST /api/v1/test-runs/:id/retry
POST /api/v1/integrations/:id/preflight
POST /api/v1/integrations/:id/dry-run
POST /api/v1/events/:eventId/replay-to-validation
```

MCP tools:

```text
run_integration_preflight
dry_run_integration
test_connection
test_auth
test_event_source
test_destination
generate_sample_payload
replay_event_to_validation
explain_test_failure
```

### 15. Deployment And Promotion

Deployment should be environment-aware.

Required concepts:

- validation environment
- production environment
- config diff
- secret mapping by environment
- deployment approval
- deployment snapshot
- rollback target
- test evidence before deploy

Deployment states:

```text
DRAFT
VALIDATION_DEPLOYED
VALIDATION_TESTED
PRODUCTION_APPROVAL_REQUIRED
PRODUCTION_APPROVED
PRODUCTION_DEPLOYED
ROLLED_BACK
```

Recommended APIs:

```http
GET  /api/v1/environments
GET  /api/v1/integrations/:id/diff?from=validation&to=production
POST /api/v1/deployments/preflight
POST /api/v1/deployments
GET  /api/v1/deployments/:id
POST /api/v1/deployments/:id/rollback
GET  /api/v1/deployments/history
```

MCP tools:

```text
get_environment_diff
run_production_preflight
request_production_approval
deploy_integration
get_deployment_history
rollback_integration
restore_config_snapshot
```

### 16. Monitoring, Diagnosis, And Repair

The current app already has strong operational data:

- delivery logs
- execution logs
- event audit
- DLQ
- alert center
- system logs
- system status
- worker health
- source checkpoints
- dashboard/analytics

The MCP server should expose diagnostic workflows over these APIs.

Diagnostic capabilities:

- diagnose one failed log
- diagnose one integration
- diagnose one org
- identify failing event types
- identify failing target APIs
- identify auth failures
- identify transform failures
- identify lookup misses
- identify rate-limit failures
- identify circuit breaker state
- identify source adapter issues
- identify worker health issues
- prepare safe fix
- apply approved config/script fix
- verify after fix

MCP tools:

```text
diagnose_log_failure
diagnose_integration
diagnose_org_failures
search_delivery_logs
get_delivery_log_detail
get_execution_trace
search_event_audit
get_dlq_entries
get_alerts
get_system_status
get_system_logs
explain_failure_root_cause
prepare_failure_fix
apply_failure_fix
verify_failure_fix
```

Existing APIs to reuse:

- `/api/v1/logs`
- `/api/v1/execution-logs`
- `/api/v1/events`
- `/api/v1/dlq`
- `/api/v1/alert-center`
- `/api/v1/system-status`
- `/api/v1/system-logs`

### 17. Operational Controls

Operational controls should exist only as typed APIs with permissions and audit.

Capabilities:

- view worker status
- view adapter status
- reload scheduled jobs
- trigger poller sync
- pause integration
- resume integration
- reset circuit breaker
- retry delivery
- bulk retry
- abandon DLQ entry
- clean stuck retrying logs
- inspect checkpoints
- reset checkpoint with approval

MCP tools:

```text
get_worker_status
get_adapter_status
pause_integration
resume_integration
reset_circuit_breaker
retry_delivery
bulk_retry_deliveries
abandon_dlq_entry
cleanup_stuck_retrying_logs
get_source_checkpoints
reset_source_checkpoint
```

High-risk actions require confirmation and audit reason.

### 18. Approval System

Production mutation through MCP must be approval-aware.

Approval-required actions:

- production deployment
- credential change
- production integration delete
- bulk retry
- bulk delete
- DLQ clear
- checkpoint reset
- circuit breaker reset in production
- system worker control
- role/user/API key changes
- request policy weakening
- disabling auth
- disabling signing
- changing target URL in production

Approval model:

```json
{
  "id": "approval_123",
  "orgId": 783,
  "environment": "production",
  "requestedBy": "user@example.com",
  "actionType": "DEPLOY_INTEGRATION",
  "summary": "Deploy Vendor X appointment integration",
  "diff": {},
  "riskLevel": "HIGH",
  "status": "PENDING",
  "approvedBy": null,
  "createdAt": "...",
  "expiresAt": "..."
}
```

Recommended APIs:

```http
POST /api/v1/approvals
GET  /api/v1/approvals
GET  /api/v1/approvals/:id
POST /api/v1/approvals/:id/approve
POST /api/v1/approvals/:id/reject
POST /api/v1/approvals/:id/execute
```

MCP tools:

```text
request_approval
list_pending_approvals
get_approval
approve_action
reject_action
execute_approved_action
```

### 19. Audit And Compliance

Every MCP tool call should create an audit event.

Audit event fields:

```json
{
  "actor": "user@example.com",
  "authType": "mcp",
  "client": "codex",
  "tool": "deploy_integration",
  "orgId": 783,
  "environment": "production",
  "argumentsSummary": {},
  "redactedArguments": {},
  "resultSummary": {},
  "status": "SUCCESS",
  "approvalId": "approval_123",
  "riskLevel": "HIGH",
  "requestId": "...",
  "traceId": "...",
  "timestamp": "..."
}
```

Requirements:

- Store tool calls.
- Store redacted inputs.
- Store result summary.
- Link to changed resources.
- Link to deployment/test/approval records.
- Export audit logs.
- Show MCP actions in existing audit UI.

### 20. MCP Tool Design Principles

Tools should be intent-based, not raw database or raw HTTP wrappers.

Prefer:

```text
diagnose_integration
generate_integration_plan
test_transform
deploy_integration
retry_failed_delivery
```

Avoid exposing as normal tools:

```text
mongo_query
mongo_update
mysql_query
ssh_exec
curl_raw
```

Raw tools, if ever added, must be break-glass only:

- super admin only
- production approval required
- reason required
- short session expiry
- full audit
- masked output
- ideally disabled by default

## MCP Tool Catalog

This section lists the full product MCP tool set. Tool names are intentionally user-intent oriented.

### Workspace Tools

```text
create_integration_workspace
list_integration_workspaces
get_integration_workspace
update_integration_workspace
archive_integration_workspace
summarize_workspace_status
```

### Documentation Tools

```text
upload_api_document
extract_api_document
analyze_api_document
list_document_endpoints
list_document_schemas
list_document_auth_schemes
summarize_api_document
```

### Feasibility And Planning Tools

```text
check_integration_feasibility
identify_missing_integration_requirements
generate_integration_plan
revise_integration_plan
approve_plan_for_draft_generation
```

### Draft And Config Tools

```text
generate_integration_draft
get_integration_draft
patch_integration_draft
validate_integration_draft
explain_integration_draft
materialize_integration_draft
```

### Integration CRUD Tools

```text
list_integrations
get_integration
create_integration
patch_integration
duplicate_integration
enable_integration
disable_integration
delete_integration
get_integration_diff
```

### Inbound Tools

```text
create_inbound_integration
configure_inbound_auth
configure_inbound_request_policy
generate_inbound_webhook_url
generate_inbound_curl
test_inbound_integration
debug_inbound_failure
replay_inbound_request
```

### Outbound Tools

```text
create_outbound_integration
configure_outbound_events
configure_outbound_target
configure_outbound_auth
configure_multi_action_delivery
configure_webhook_signing
test_outbound_delivery
generate_outbound_curl
```

### Lifecycle And Condition Tools

```text
configure_delayed_delivery
configure_recurring_delivery
generate_scheduling_script
test_scheduling_script
configure_subject_extraction
preview_subject_extraction
configure_lifecycle_rules
preview_lifecycle_cancellation
configure_condition_gated_delivery
preview_condition_rules
```

### Scheduled Job Tools

```text
create_scheduled_job
configure_job_schedule
configure_job_data_source
test_job_data_source
preview_scheduled_job_data
generate_job_transform
test_scheduled_job
execute_scheduled_job_now
get_scheduled_job_logs
debug_scheduled_job_failure
```

### Event And Source Tools

```text
list_event_types
get_event_type_schema
create_event_type
update_event_type_schema
infer_event_schema_from_payload
configure_event_source
test_event_source
get_event_source_status
get_source_checkpoints
reset_source_checkpoint
push_test_event
import_events
replay_event_to_validation
```

### Transform And Lookup Tools

```text
generate_transform
explain_transform
fix_transform
test_transform
validate_transform_output
suggest_field_mappings
detect_required_lookups
list_lookup_tables
create_lookup_table_draft
generate_lookup_import_template
test_lookup_mapping
import_lookup_rows
export_lookup_rows
```

### Credential Tools

```text
list_required_credentials
list_credentials
create_credential_placeholder
get_credential_status
validate_credentials
rotate_credential
```

### Testing Tools

```text
run_integration_preflight
dry_run_integration
test_connection
test_auth
test_event_source
test_destination
generate_sample_payload
explain_test_failure
```

### Deployment Tools

```text
get_environment_diff
run_production_preflight
request_production_approval
deploy_integration
get_deployment_history
rollback_integration
restore_config_snapshot
```

### Operations And Diagnosis Tools

```text
diagnose_log_failure
diagnose_integration
diagnose_org_failures
search_delivery_logs
get_delivery_log_detail
get_execution_trace
search_event_audit
get_dlq_entries
get_alerts
get_system_status
get_system_logs
explain_failure_root_cause
prepare_failure_fix
apply_failure_fix
verify_failure_fix
retry_delivery
bulk_retry_deliveries
abandon_dlq_entry
cleanup_stuck_retrying_logs
reset_circuit_breaker
```

### Approval And Audit Tools

```text
request_approval
list_pending_approvals
get_approval
approve_action
reject_action
execute_approved_action
search_mcp_audit_logs
get_mcp_audit_event
```

## Required API Surface Additions

Many current routes can be reused. The largest missing API areas are below.

### Integration Workspaces

```http
POST   /api/v1/integration-workspaces
GET    /api/v1/integration-workspaces
GET    /api/v1/integration-workspaces/:id
PATCH  /api/v1/integration-workspaces/:id
DELETE /api/v1/integration-workspaces/:id
```

### Documents

```http
POST /api/v1/integration-documents
GET  /api/v1/integration-documents/:id
POST /api/v1/integration-documents/:id/extract
GET  /api/v1/integration-documents/:id/extraction
```

### Feasibility And Planning

```http
POST /api/v1/integration-workspaces/:id/feasibility
GET  /api/v1/integration-workspaces/:id/feasibility
POST /api/v1/integration-workspaces/:id/plan
GET  /api/v1/integration-workspaces/:id/plan
```

### Drafts

```http
POST /api/v1/integration-workspaces/:id/drafts/generate
GET  /api/v1/integration-workspaces/:id/drafts
GET  /api/v1/integration-drafts/:id
PATCH /api/v1/integration-drafts/:id
POST /api/v1/integration-drafts/:id/validate
POST /api/v1/integration-drafts/:id/materialize
```

### Credentials

```http
POST   /api/v1/credentials
GET    /api/v1/credentials
GET    /api/v1/credentials/:id
PATCH  /api/v1/credentials/:id
POST   /api/v1/credentials/:id/secret-values
POST   /api/v1/credentials/:id/test
POST   /api/v1/credentials/:id/rotate
DELETE /api/v1/credentials/:id
```

### Transforms

```http
POST /api/v1/transforms/generate
POST /api/v1/transforms/explain
POST /api/v1/transforms/test
POST /api/v1/transforms/validate-output
```

### Test Runs

```http
POST /api/v1/test-runs
GET  /api/v1/test-runs/:id
POST /api/v1/test-runs/:id/retry
POST /api/v1/integrations/:id/preflight
POST /api/v1/integrations/:id/dry-run
POST /api/v1/events/:eventId/replay-to-validation
```

### Environments And Deployments

```http
GET  /api/v1/environments
GET  /api/v1/integrations/:id/diff?from=validation&to=production
POST /api/v1/deployments/preflight
POST /api/v1/deployments
GET  /api/v1/deployments/:id
POST /api/v1/deployments/:id/rollback
GET  /api/v1/deployments/history
```

### Approvals

```http
POST /api/v1/approvals
GET  /api/v1/approvals
GET  /api/v1/approvals/:id
POST /api/v1/approvals/:id/approve
POST /api/v1/approvals/:id/reject
POST /api/v1/approvals/:id/execute
```

### MCP Sessions And Audit

```http
POST /api/v1/mcp/sessions
GET  /api/v1/mcp/sessions/current
POST /api/v1/mcp/sessions/refresh
POST /api/v1/mcp/sessions/revoke
GET  /api/v1/mcp/tools
GET  /api/v1/mcp/audit
GET  /api/v1/mcp/audit/:id
```

## MCP Workflow Contract Additions

The MCP server needs additional typed workflow operations.

Recommended operations:

```text
docs.extract
integration.feasibility
integration.plan
integration.draft.generate
integration.draft.validate
credentials.requirements.extract
lookups.requirements.extract
test.plan.generate
deployment.preflight.analyze
operations.diagnose
operations.fix.prepare
```

### `integration.feasibility`

Purpose:

Analyze extracted API docs, source event schemas, existing gateway capabilities, and user requirements to decide feasibility.

Output:

- feasible
- confidence
- integration types
- required gateway capabilities
- required credentials
- required events
- required data sources
- required lookups
- missing information
- risks
- recommended next steps

### `integration.plan`

Purpose:

Create a structured implementation plan from feasibility output.

Output:

- summary
- implementation steps
- resources to create
- test plan
- deployment plan
- monitoring plan
- rollback plan
- assumptions

### `integration.draft.generate`

Purpose:

Generate executable draft configs for the actual backend integration objects.

Output:

- integration drafts
- scheduled job drafts
- event source drafts
- lookup table drafts
- credential placeholders
- flow graph drafts
- warnings

### `operations.diagnose`

Purpose:

Analyze logs, execution traces, event audit, DLQ, source status, and integration config to identify root cause.

Output:

- root cause
- evidence
- severity
- affected resources
- recommended fix
- safe patch candidates
- verification steps

## Security Model

### Core Rules

- MCP never directly accesses databases.
- MCP never directly SSHes into servers.
- MCP never receives raw secret values in normal tool output.
- All MCP tool calls are audited.
- All production mutations require scoped permission.
- High-risk production mutations require approval.
- Every mutating operation must have dry-run or diff support where practical.

### Risk Levels

Low risk:

- Read logs.
- Read integration config.
- Read event schema.
- Analyze docs.
- Generate draft.
- Run validation test in validation environment.

Medium risk:

- Create validation integration.
- Update validation transform.
- Retry single failed delivery.
- Test destination connection.
- Create lookup table in validation.

High risk:

- Production integration update.
- Production credential update.
- Production deploy.
- Bulk retry.
- Checkpoint reset.
- Circuit breaker reset.
- Delete logs/DLQ entries.
- User/API key/role changes.
- Worker control.

### Confirmation Policy

Confirmation is required for:

- all high-risk actions
- all production mutations
- all deletes
- all bulk actions
- all credential changes
- all rollback operations
- all checkpoint resets
- all worker-control operations

Confirmation should include:

- action summary
- affected org
- environment
- resource diff
- expected impact
- rollback option
- approval requirement if applicable

## Environment Model

The product should explicitly model environments.

Required environments:

- validation
- production

Optional future environments:

- development
- staging
- sandbox

Environment-specific resources:

- base URLs
- credentials
- event source configs
- enabled/disabled state
- deployment status
- test run evidence

The MCP tool input should always include or infer environment. Dangerous defaults should be avoided. If the environment is ambiguous for a mutating operation, the tool must ask for clarification or default to validation only.

## Web Application Role

Users may not want to open the web app daily, but it remains essential.

The web app should be the place for:

- viewing integration workspace state
- reviewing generated plans
- visualizing draft flows
- entering secrets securely
- reviewing diffs
- approving production changes
- browsing audit history
- inspecting logs and traces visually
- managing users/roles/orgs
- viewing deployment history
- manually overriding MCP results

New web surfaces needed:

- Integration Workspaces
- Plan Review
- Draft Review
- Credential Placeholders
- Test Run Results
- Approval Center
- Deployment History
- MCP Audit Logs
- MCP Session Management

## Implementation Architecture

### MCP Server Shape

The MCP server can be implemented as either:

- a standalone service that calls the existing backend API, or
- an embedded module inside the backend process exposing MCP transport.

Recommended initial architecture:

```text
MCP Server Service
  - transport: stdio for local/development
  - transport: HTTP/SSE or streamable HTTP for team usage
  - auth: exchanged user/session token
  - client: Integration Control Plane API client
  - audit: API-backed MCP audit endpoint
```

Standalone is cleaner because:

- MCP protocol concerns stay separate from Express routes.
- It can be deployed independently.
- Local stdio and remote transport can share the same tool implementation.
- It avoids mixing MCP protocol handling into the main runtime server.

### API Client

The MCP server should use a typed API client:

```text
apiClient.integrations.list()
apiClient.integrationWorkspaces.create()
apiClient.documents.upload()
apiClient.feasibility.run()
apiClient.drafts.generate()
apiClient.testRuns.create()
apiClient.deployments.create()
apiClient.logs.search()
apiClient.dlq.retry()
```

The API client should handle:

- base URL
- environment
- auth token
- request IDs
- retries for safe reads
- timeout
- structured errors
- redaction before logging

## Existing APIs To Reuse

Current routes that MCP can use immediately or with thin wrappers:

```text
/api/v1/outbound-integrations
/api/v1/inbound-integrations
/api/v1/integrations
/api/v1/logs
/api/v1/execution-logs
/api/v1/events
/api/v1/event-sources
/api/v1/scheduled-integrations
/api/v1/scheduled-jobs
/api/v1/dlq
/api/v1/alert-center
/api/v1/system-status
/api/v1/system-logs
/api/v1/lookups
/api/v1/templates
/api/v1/field-schemas
/api/v1/providers
/api/v1/sender-profiles
/api/v1/versions
/api/v1/admin
/api/v1/admin/audit
/api/v1/users
/api/v1/admin/roles
```

## Current Gaps To Close

### Product/Data Gaps

- No Integration Workspace model.
- No durable API document model.
- No broad feasibility model.
- No structured integration plan model.
- No draft lifecycle separate from runtime config.
- No credential placeholder model.
- No approval workflow for production MCP actions.
- No environment promotion model.
- No deployment history built around validation-to-production diffs.
- No MCP session/audit model.

### MCP Gaps

- No durable integration workspace model.
- No broad feasibility and planning workflow.
- No full draft generation workflow.
- No credential requirement extraction workflow.
- No lookup requirement extraction workflow.
- No deployment preflight workflow.

### API Gaps

- No workspaces API.
- No documents API.
- No drafts API.
- No credentials API.
- No approvals API.
- No deployments API.
- No MCP sessions/audit API.
- Transform/test APIs are spread across routes and should be normalized.

### Runtime/Operational Gaps

- HTTP push adapter is not fully wired according to docs.
- Scheduled job model and delayed integration model need clearer product separation in MCP.
- Flow builder representation is simplified compared to backend config.
- Some docs and route names still overlap around "inbound integrations" vs "event-source ingestion".

## Build Order

This is not an MVP scope reduction. It is a practical order for building the full product without creating unsafe surfaces first.

### Stage 1: API-Backed MCP Foundation

- MCP server skeleton.
- API client.
- MCP auth/session exchange.
- Tool registry.
- Tool permission mapping.
- MCP audit event creation.
- Read-only tools for org, integrations, logs, event audit, DLQ, system status, event sources, scheduled jobs, lookups.

Outcome:

Users can ask diagnostic and discovery questions through MCP without mutating runtime state.

### Stage 2: Integration Workspace And Document Intake

- Integration workspace model.
- Document upload/extraction.
- Feasibility workflow.
- Integration plan workflow.
- Workspace UI.
- MCP tools for upload, analyze, plan, and missing-requirement extraction.

Outcome:

Users can upload docs and get a grounded integration plan with missing inputs.

### Stage 3: Draft Generation

- Draft models.
- Draft generation workflow.
- Draft validation API.
- Transform and lookup draft generation.
- Credential placeholder generation.
- Flow graph draft generation.
- Draft review UI.

Outcome:

Users can ask MCP to create a full integration draft without mutating production runtime.

### Stage 4: Testing And Validation Deployment

- Test run model.
- Dry-run APIs.
- Auth/source/destination/transform/schedule tests.
- Validation environment materialization.
- Replay-to-validation.
- MCP tools for testing and explaining test failures.

Outcome:

Users can build and prove integrations in validation from MCP.

### Stage 5: Approval And Production Deployment

- Approval model.
- Environment diff.
- Deployment model.
- Config snapshots.
- Rollback.
- Approval center UI.
- MCP deployment tools.

Outcome:

Users can promote tested integrations to production through governed MCP workflows.

### Stage 6: Operations And Repair

- Full diagnostic orchestration.
- Safe fix preparation.
- Approved fix application.
- Post-fix verification.
- Circuit breaker/checkpoint/DLQ operational tools.
- MCP audit search UI.

Outcome:

Users can diagnose and repair production integration failures end to end.

## Success Criteria

The product is complete when a user can do the following from Codex, Claude Desktop, Cursor, or another MCP client:

1. Upload vendor API docs and sample payloads.
2. Ask whether the integration is feasible.
3. Receive a structured plan and missing requirements.
4. Provide credentials securely.
5. Generate outbound/inbound/scheduled integration drafts.
6. Generate transforms and lookup tables.
7. Test the integration in validation.
8. Review diffs and test evidence.
9. Request and receive production approval.
10. Deploy to production.
11. Monitor delivery results.
12. Diagnose failures.
13. Apply safe fixes with audit and approval.
14. Roll back when needed.

## Non-Goals

These should not be part of the normal MCP product:

- Raw MongoDB query/update tools.
- Raw MySQL query/update tools.
- Raw SSH command execution.
- Unreviewed production mutation.
- Returning secrets to MCP clients.
- Generating configs that bypass backend validation.
- Maintaining separate MCP-only business logic.

## Open Questions

- Should the MCP server be a standalone service or embedded in the backend process?
- What remote MCP transport should be used for team access?
- How should user authentication be exchanged from MCP clients that do not support browser login?
- Should validation and production be separate deployments, separate databases, or environment-scoped records in one deployment?
- Should credentials be stored as new first-class records or integrated with existing provider/sender profile config first?
- How should approval notifications be delivered: email, Slack, in-app, or all?
- How much of the flow-builder model should be upgraded to represent the full backend config?

## Recommended Next Decision

Before implementation, write an ADR for:

> MCP must be API-backed and must not directly access databases or SSH.

That decision is foundational. It prevents the MCP product from becoming an unsafe raw operator and keeps all privileged behavior inside the existing Integration Control Plane API, where it can be validated, audited, permissioned, tested, and rolled back.
