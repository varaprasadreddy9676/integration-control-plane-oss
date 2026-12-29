export type IntegrationScope = 'ENTITY_ONLY' | 'INCLUDE_CHILDREN';
export type TransformationMode = 'NONE' | 'SCRIPT';
export type OutgoingAuthType = 'NONE' | 'API_KEY' | 'BASIC' | 'BEARER' | 'OAUTH2' | 'CUSTOM' | 'CUSTOM_HEADERS';
export type DeliveryMode = 'IMMEDIATE' | 'DELAYED' | 'RECURRING' | 'WAIT_FOR_CONDITION' | 'WAIT_FOR_EVENT';
export type ScheduledIntegrationStatus = 'PENDING' | 'SENT' | 'FAILED' | 'CANCELLED' | 'OVERDUE';
export type SubjectExtractionMode = 'PATHS' | 'SCRIPT';
export type FollowUpRuleMode = 'SIMPLE' | 'SCRIPT';
export type LifecycleAction = 'CANCEL_PENDING' | 'RESCHEDULE_PENDING' | 'REPLACE_EXISTING' | 'IGNORE';
export type ConditionAction = 'RELEASE_HELD' | 'DISCARD_HELD';
export type ReleaseTimingMode = 'IMMEDIATE' | 'OFFSET_FROM_EVENT_FIELD';
export type ReleaseOffsetUnit = 'MINUTES' | 'HOURS' | 'DAYS';
export type ConditionPredicateOperator =
  | 'EQUALS'
  | 'NOT_EQUALS'
  | 'GREATER_THAN'
  | 'GREATER_THAN_OR_EQUAL'
  | 'LESS_THAN'
  | 'LESS_THAN_OR_EQUAL'
  | 'EXISTS'
  | 'NOT_EXISTS'
  | 'CONTAINS';
export type ConditionPredicateValueType = 'STRING' | 'NUMBER' | 'BOOLEAN' | 'DATE';

export interface SubjectExtraction {
  mode: SubjectExtractionMode;
  paths?: Record<string, string | string[]>;
  script?: string;
}

export interface LifecycleRule {
  eventTypes: string[];
  action: LifecycleAction;
  matchKeys: string[];
  ruleMode?: FollowUpRuleMode;
  script?: string;
}

export interface ConditionPredicate {
  fieldPath: string;
  operator: ConditionPredicateOperator;
  valueType: ConditionPredicateValueType;
  value?: string | number | boolean | null;
}

export interface ConditionReleaseTiming {
  mode: ReleaseTimingMode;
  eventFieldPath?: string;
  offsetValue?: number;
  offsetUnit?: ReleaseOffsetUnit;
}

export interface ConditionRule {
  eventTypes: string[];
  action: ConditionAction;
  matchKeys: string[];
  ruleMode?: FollowUpRuleMode;
  script?: string;
  conditions?: ConditionPredicate[];
  releaseTiming?: ConditionReleaseTiming;
}

export interface ConditionConfig {
  payloadStrategy?: 'ORIGINAL_EVENT';
  expiresAfterMs?: number | null;
  releaseRules?: ConditionRule[];
  discardRules?: ConditionRule[];
}

export interface SchedulingConfig {
  script: string;
  timezone?: string;
  description?: string;
}

export interface ScheduledIntegration {
  id: string;
  integrationConfigId: string;
  integrationName: string;
  tenantId: number;
  orgId?: number;
  originalEventId: string;
  eventType: string;
  scheduledFor: string;
  status: ScheduledIntegrationStatus;
  payload?: Record<string, unknown>;
  targetUrl: string;
  httpMethod: 'POST' | 'PUT';
  errorMessage?: string;
  deliveredAt?: string;
  attemptCount?: number;
  cancellationInfo?: {
    entityId?: number;
    scheduledDateTime?: string;
  };
  subject?: {
    subjectType?: string | null;
    action?: string | null;
    eventType?: string | null;
    data?: Record<string, unknown> | null;
  } | null;
  subjectExtraction?: SubjectExtraction | null;
  lifecycleRules?: LifecycleRule[];
  conditionConfig?: ConditionConfig | null;
  recurringConfig?: Record<string, unknown>;
  cancelReason?: string | null;
  deliveryLogId?: string;
  retryReason?: string;
  retriedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrationAction {
  /** Permanent destination id, assigned by the server; send it back unchanged. */
  id?: string;
  name: string;
  kind?: 'HTTP' | 'COMMUNICATION' | string;
  condition?: string;
  targetUrl?: string;
  httpMethod?: 'POST' | 'PUT';
  communicationConfig?: {
    channel?: string;
    provider?: string;
    smtp?: {
      host?: string;
      port?: number;
      username?: string;
      password?: string;
      fromEmail?: string;
    };
    [key: string]: unknown;
  };
  transformationMode?: TransformationMode;
  transformation?: {
    mode?: TransformationMode;
    script?: string;
  };
}

export interface IntegrationConfig {
  id: string;
  /** The integration is holding new sends instead of sending them (issue #33). */
  holdPaused?: boolean;
  /** How many events a holding integration has waiting. */
  heldWaiting?: number;
  type?: string;
  name: string;
  eventType: string;
  tenantId: number;
  entityName: string;
  scope: IntegrationScope;
  excludedOrgUnits?: number[];
  targetUrl: string;
  httpMethod: 'POST' | 'PUT';
  outgoingAuthType: OutgoingAuthType;
  outgoingAuthConfig?: Record<string, unknown>;
  inboundAuthType?: string | null;
  inboundAuthConfig?: Record<string, unknown> | null;
  requestPolicy?: {
    allowedIpCidrs?: string[];
    allowedBrowserOrigins?: string[];
    rateLimit?: {
      enabled?: boolean;
      maxRequests?: number;
      windowSeconds?: number;
    };
  } | null;
  rateLimits?: {
    enabled?: boolean;
    maxRequests?: number;
    windowSeconds?: number;
  } | null;
  // URLs fetched before each delivery (e.g. a document the target downloads later)
  preDeliveryChecks?: Array<{
    name?: string;
    urlPath: string;
    source?: 'request' | 'event';
    method?: 'GET' | 'HEAD';
    timeoutMs?: number;
    expectedContentTypes?: string[];
    minBytes?: number;
    onMissingUrl?: 'PASS' | 'FAIL';
  }> | null;
  // Asks the provider what became of each accepted send (delivered, read, failed)
  deliveryFollowUp?: DeliveryFollowUpConfig | null;
  /** Pipeline stages (Delivery tab); see services/stages-api.ts. */
  stages?: import('../services/stages-api').StageConfig[];
  send?: import('../services/stages-api').SendBindings | null;
  stagesPaused?: boolean;
  /** Pause between destinations, in milliseconds; null uses the organization default. */
  actionDelayMs?: number | null;
  stageBudgetMs?: number | null;
  stageMigration?: { state: 'SHADOW' | 'SWITCHED' | 'ROLLING_BACK' | 'ROLLED_BACK'; sources?: string[] } | null;
  isActive: boolean;
  timeoutMs: number;
  retryCount: number;
  retryDelaySeconds?: number | null;
  transformationMode: TransformationMode;
  transformation?: {
    mode: TransformationMode;
    script?: string;
  };
  responseTransformation?: {
    mode?: string;
    script?: string;
    [key: string]: unknown;
  } | null;
  customHeaders?: Record<string, string> | null;
  actions?: IntegrationAction[]; // Multi-action integration support
  /** Permanent id of the destination of an integration that sends once (assigned by the server). */
  primaryActionId?: string | null;
  /** Explicitly opts this integration into the durable actions-as-steps engine. */
  useStepsForActions?: boolean;
  isInherited?: boolean;
  sourceEntityName?: string;
  // Integration signing (opt-in security feature)
  enableSigning?: boolean;
  signingSecret?: string;
  signingSecrets?: string[];
  signatureVersion?: string;
  // Delivery scheduling (opt-in scheduling feature)
  deliveryMode?: DeliveryMode;
  schedulingConfig?: SchedulingConfig;
  resourceType?: string | null;
  subjectExtraction?: SubjectExtraction | null;
  lifecycleRules?: LifecycleRule[];
  conditionConfig?: ConditionConfig | null;
  cancelOnEvents?: string[];
  // Lookup configurations
  lookups?: LookupConfig[];
  // Provider tag — human-readable label e.g. "QikChat WhatsApp", "ClevrTap"
  provider?: string | null;
  updatedAt: string;
}

export type DeliveryStatus = 'PENDING' | 'QUEUED' | 'SUCCESS' | 'FAILED' | 'RETRYING' | 'ABANDONED' | 'SKIPPED';
export type EventAuditStatus = 'RECEIVED' | 'PROCESSING' | 'DELIVERED' | 'SKIPPED' | 'FAILED' | 'STUCK';

export type AlertChannel = 'EMAIL' | 'SMS' | 'WHATSAPP' | 'SLACK' | 'WEBHOOK' | 'IN_APP';
export type AlertStatus = 'SENT' | 'FAILED' | 'SKIPPED';

export interface AlertCenterLog {
  id: string;
  tenantId: number;
  type: string;
  channel: AlertChannel | string;
  status: AlertStatus | string;
  subject?: string | null;
  recipients?: string[];
  totalFailures?: number | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  errorMessage?: string | null;
  errorStack?: string | null;
  payload?: any | null;
  providerUrl?: string | null;
  providerResponse?: { status: number; body: string } | null;
  createdAt: string;
}

export interface DeliveryAttempt {
  attemptNumber: number;
  status: DeliveryStatus;
  responseStatus: number | null;
  responseBody?: string;
  responseTimeMs: number | null;
  errorMessage?: string;
  requestPayload: Record<string, unknown>;
  requestHeaders: Record<string, unknown>;
  targetUrl: string;
  httpMethod: string;
  attemptedAt: string;
  retryReason?: string;
}

export interface DeliveryFollowUpConfig {
  enabled: boolean;
  script: string;
  /** Seconds after the send for each check (10 s to 7 days, at most 8). */
  checkAfterSeconds?: number[];
}

/**
 * What became of an accepted send, once its follow-up script has checked: any
 * short word the script chose (DELIVERED, READ, SIGNED_OFF...), or the gateway's
 * own PENDING, UNKNOWN or NOT_TRACKED.
 */
export type FollowUpStatus = string;

/** One request a follow-up script made, with credentials masked. */
export interface FollowUpHttpCall {
  method: string;
  url: string;
  headers?: Record<string, string> | null;
  statusCode: number | null;
  durationMs: number | null;
  error?: string | null;
  responseBody?: string | null;
}

/** One run of the follow-up script. */
export interface FollowUpCheck {
  check: number;
  at: string;
  outcome: 'RESULT' | 'SKIPPED' | 'ERROR';
  status?: FollowUpStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
  error?: string | null;
  reason?: string | null;
  durationMs?: number;
  httpCalls: FollowUpHttpCall[];
}

export interface DeliveryFollowUp {
  status: FollowUpStatus;
  /** What each check asked and was told, oldest first. */
  history?: FollowUpCheck[];
  /** True when no more checks will run. */
  done: boolean;
  checks: number;
  lastCheckedAt?: string | null;
  nextCheckAt?: string | null;
  deliveredAt?: string | null;
  readAt?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  /** Why the last check failed (the script threw, the provider was unreachable). */
  lastError?: string | null;
  /** Why tracking stopped (the script called skip()). */
  reason?: string | null;
}

export interface DeliveryLog {
  integrationRevision?: string | number | null;
  nextRetryAt?: string | null;
  outcomeUnknown?: { at?: string } | null;
  redaction?: { applied?: boolean } | null;
  id: string;
  integrationConfigId?: string | null;
  integrationName?: string | null;
  eventType: string;
  messageId?: string | null; // id of the source event (Event Audit eventId); replay_* for replays
  integrationType?: string;
  direction?: 'INBOUND' | 'OUTBOUND' | 'SCHEDULED' | string;
  triggerType?: 'EVENT' | 'SCHEDULED' | 'MANUAL' | 'REPLAY' | string;
  actionName?: string | null;
  actionIndex?: number | null;
  status: DeliveryStatus;
  errorCategory?: string | null;
  /** A real HTTP answer from the partner; null for held, skipped, HL7, adapters and lost answers. */
  responseStatus: number | null;
  gatewayOutcome?: 'sent' | 'held' | 'skipped' | 'failed_before_send' | null;
  partnerOutcome?: 'accepted' | 'rejected' | 'no_answer' | 'unknown' | 'not_applicable' | null;
  partnerEvidence?: { kind: 'http' | 'hl7_ack' | 'adapter'; httpStatus?: number; ackCode?: string; adapterCode?: string } | null;
  recipientOutcome?: 'confirmed' | 'not_confirmed' | 'unavailable' | null;
  responseTimeMs: number;
  attemptCount: number;
  createdAt: string;
  errorMessage?: string;
  originalPayload?: Record<string, unknown> | string | null;
  requestPayload: Record<string, unknown>;
  responseBody?: string;
  targetUrl?: string;
  httpMethod?: string;
  request?: {
    headers?: Record<string, unknown>;
    body?: unknown;
    url?: string | null;
    method?: string | null;
  };
  requestHeaders?: Record<string, unknown>; // Actual request headers sent (for debugging)
  followUp?: DeliveryFollowUp | null;
  /** The latest status of each pipeline stage, by stage id (bodies are fetched with the details). */
  stageSummary?: Record<string, { status?: string | null; done?: boolean; outcome?: string; seq?: number; name?: string; hook?: string | null }> | null;
  integrationConfig?: IntegrationConfig; // Enhanced with integration configuration details
  retryAttempts?: DeliveryAttempt[]; // Detailed retry attempts for enhanced UI
  metadata?: {
    recordsFetched?: number;
    dataFetched?: unknown;
    transformedPayload?: unknown;
    senderRouting?: {
      enabled?: boolean;
      requestedFrom?: string | null;
      routingDecision?: string | null;
      senderProfile?: {
        id?: string;
        key?: string | null;
        name?: string;
        fromEmail?: string | null;
        provider?: string;
        isDefault?: boolean;
      } | null;
    };
    httpRequest?: {
      method?: string;
      url?: string;
      headers?: Record<string, unknown>;
      body?: unknown;
    };
    curlCommand?: string;
    errorContext?: {
      stage?: string;
    };
    scriptLogs?: Array<{ level: 'info' | 'warn' | 'error'; message: string; ts: string }>;
    reason?: string;
  };
}

export interface EventAuditTimelineEntry {
  ts: string;
  stage: string;
  details?: string;
}

export interface EventAuditRecord {
  id?: string;
  _id?: string;
  eventId: string;
  eventKey?: string;
  eventType?: string;
  source?: string;
  sourceId?: string;
  tenantId?: number;
  orgId?: number | null;
  receivedAt?: string;
  processingStartedAt?: string;
  processedAt?: string;
  processingCompletedAt?: string;
  processingTimeMs?: number;
  status?: EventAuditStatus;
  skipCategory?: string | null;
  skipReason?: string | null;
  duplicateType?: string | null;
  errorMessage?: string | null;
  errorStack?: string | null;
  payload?: any | null;
  payloadHash?: string;
  payloadSummary?: Record<string, unknown>;
  payloadSize?: number;
  deliveryStatus?: {
    integrationsMatched?: number;
    deliveredCount?: number;
    failedCount?: number;
    deliveryLogIds?: string[];
  };
  integrationIds?: string[];
  timeline?: EventAuditTimelineEntry[];
}

export interface DashboardSummary {
  totalDeliveries24h: number;
  successRate24h: number;
  failedCount24h: number;
  skippedCount24h?: number;
  avgResponseTimeMs24h: number;
  integrationHealth: Array<{
    id: string;
    name: string;
    status: 'GREEN' | 'YELLOW' | 'RED';
    failureCount24h: number;
  }>;
  recentFailures: DeliveryLog[];
}

export interface TenantInfo {
  orgId: number;
  tenantName: string;
  tenantCode: string;
  tenantEmail?: string | null;
  tenantPhone?: string | null;
  tenantAddress?: string | null;
  tenantTags?: string[] | null;
  region: string;
  timezone: string;
  childEntities: Array<{ rid: number; name: string; code: string }>;
}

export interface IntegrationTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  eventType: string;
  targetUrl?: string;
  httpMethod: 'GET' | 'POST' | 'PUT' | 'DELETE';
  authType?: OutgoingAuthType;
  authConfig?: Record<string, any>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retryCount?: number;
  transformationMode?: TransformationMode | null;
  transformation?: {
    mode?: TransformationMode;
    script?: string;
  };
  actions?: Array<{
    name: string;
    condition?: string;
    targetUrl?: string;
    httpMethod?: string;
    transformationMode?: TransformationMode;
    transformation?: {
      script?: string;
    };
  }>;
  isActive?: boolean;
  metadata?: {
    source?: string;
    version?: string;
    tags?: string[];
    documentation?: string;
    placeholders?: Record<string, string>;
    examples?: Array<{
      name: string;
      eventType?: string;
      templateName?: string;
      params?: string[];
    }>;
    vendor?: string;
  };
  createdAt?: string;
  updatedAt?: string;
  isCustom?: boolean;
}

// Lookup Tables
export type UnmappedBehavior = 'PASSTHROUGH' | 'FAIL' | 'DEFAULT';

export interface LookupSource {
  id: string;
  label?: string;
}

export interface LookupTarget {
  id: string;
  label?: string;
}

export interface Lookup {
  id: string;
  orgId: number;
  orgUnitRid: number | null;
  tenantId?: number | null;
  type: string;
  source: LookupSource;
  target: LookupTarget;
  isActive: boolean;
  version: number;
  usageCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
}

export interface LookupConfig {
  type: string;
  sourceField: string;
  targetField: string;
  unmappedBehavior: UnmappedBehavior;
  defaultValue?: string;
}

export interface LookupStats {
  totalMappings: number;
  activeParent: number;
  activeEntity: number;
  typesCount: number;
  mostUsedTypes: Array<{
    type: string;
    count: number;
    lastUsedAt: string | null;
  }>;
  recentlyUsed: Array<{
    type: string;
    sourceId: string;
    targetId: string;
    usageCount: number;
    lastUsedAt: string;
  }>;
}

export interface LookupImportResult {
  imported: number;
  updated: number;
  skipped: number;
  /** `row` for a row that could not be read, `sourceId` for one that could not be saved. */
  errors: Array<{
    row?: number;
    sourceId?: string;
    error: string;
  }>;
}

export interface LookupTestResult {
  originalPayload: Record<string, any>;
  transformedPayload: Record<string, any>;
  appliedMappings: Array<{
    field: string;
    sourceValue: any;
    targetValue: any;
    mappingType: string;
  }>;
  unmappedFields: Array<{
    field: string;
    value: any;
    reason: string;
  }>;
}
