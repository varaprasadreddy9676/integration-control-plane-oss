import type { IntegrationConfig } from '../../../../../mocks/types';

interface BuildIntegrationSavePayloadOptions {
  values: Record<string, any>;
  existingIntegration?: Partial<IntegrationConfig> | null;
  outgoingAuthConfig?: Record<string, unknown> | null;
  subjectExtraction?: IntegrationConfig['subjectExtraction'];
  lifecycleRules: IntegrationConfig['lifecycleRules'];
  conditionConfig?: IntegrationConfig['conditionConfig'];
  transformationMode: IntegrationConfig['transformationMode'];
}

type PreDeliveryCheck = NonNullable<IntegrationConfig['preDeliveryChecks']>[number];

// Cleared optional inputs come back as null or empty; send them as absent so
// the API applies its defaults instead of rejecting the value.
const buildPreDeliveryChecks = (checks: unknown): IntegrationConfig['preDeliveryChecks'] => {
  if (checks === undefined) return undefined;
  if (!Array.isArray(checks) || checks.length === 0) return null;
  return checks.map(
    (check) =>
      Object.fromEntries(
        Object.entries(check || {}).filter(
          ([, value]) => value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)
        )
      ) as PreDeliveryCheck
  );
};

// Untouched stays untouched (undefined); a switched-off follow-up is kept, so
// the server does not fall back to the provider's default for it.
const buildDeliveryFollowUp = (value: unknown): IntegrationConfig['deliveryFollowUp'] => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') return null;
  const config = value as { enabled?: boolean; script?: string; checkAfterSeconds?: number[] };
  return {
    enabled: config.enabled === true,
    script: (config.script || '').trim(),
    ...(Array.isArray(config.checkAfterSeconds) ? { checkAfterSeconds: config.checkAfterSeconds } : {}),
  };
};

/**
 * Keep the editable top-level form fields in one explicit save contract.
 * This prevents a field from being rendered and restored correctly but then
 * silently disappearing when the route rebuilds the request payload.
 */
export const buildIntegrationSavePayload = ({
  values,
  existingIntegration,
  outgoingAuthConfig,
  subjectExtraction,
  lifecycleRules,
  conditionConfig,
  transformationMode,
}: BuildIntegrationSavePayloadOptions): IntegrationConfig => ({
  id: existingIntegration?.id ?? `wh_${Date.now()}`,
  name: values.name,
  eventType: values.eventType,
  tenantId: existingIntegration?.tenantId ?? 100,
  entityName: existingIntegration?.entityName ?? 'Current Entity',
  scope: values.scope,
  excludedOrgUnits: values.excludedOrgUnits,
  provider: values.provider,
  targetUrl: values.targetUrl,
  httpMethod: values.httpMethod,
  outgoingAuthType: values.outgoingAuthType,
  outgoingAuthConfig: outgoingAuthConfig ?? undefined,
  isActive: values.isActive,
  timeoutMs: values.timeoutMs,
  retryCount: values.retryCount,
  retryDelaySeconds: values.retryDelaySeconds ?? null,
  rateLimits: values.rateLimits,
  preDeliveryChecks: buildPreDeliveryChecks(values.preDeliveryChecks),
  deliveryFollowUp: buildDeliveryFollowUp(values.deliveryFollowUp),
  // Pipeline stages (Delivery tab). Untouched stays untouched: sent back unchanged,
  // which the server does not count as a change of stages.
  stages: values.stages,
  send: values.send,
  stagesPaused: values.stagesPaused,
  // Pause between destinations for this integration; empty uses the organization default.
  actionDelayMs: values.actionDelayMs,
  deliveryMode: values.deliveryMode,
  schedulingConfig: values.schedulingConfig,
  resourceType: values.resourceType || null,
  subjectExtraction,
  lifecycleRules,
  conditionConfig,
  transformationMode,
  updatedAt: new Date().toISOString(),
  // Lookups are not editable in this form; preserve them on every save.
  lookups: existingIntegration?.lookups ?? [],
});
