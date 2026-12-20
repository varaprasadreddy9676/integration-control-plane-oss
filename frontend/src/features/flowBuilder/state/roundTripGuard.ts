/**
 * Round-trip guard between the step-list editor and the flow builder (#35).
 *
 * Hard rule: any conversion that cannot round-trip cleanly is blocked with a
 * plain-language explanation rather than silently dropping advanced settings,
 * and masked secret values are never round-tripped back to the server.
 */

import type { BackendIntegrationPayload, FlowState } from './flowTypes';

export interface ConversionIssue {
  field: string;
  reason: string;
}

export interface NodeConversionIssue {
  nodeId: string;
  nodeType: string;
  reason: string;
}

const SECRET_MASK = '********';

function stripMaskedSecrets(value: unknown): unknown {
  if (value === SECRET_MASK) return undefined;
  if (Array.isArray(value)) return value.map(stripMaskedSecrets);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripMaskedSecrets(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

/**
 * Checks whether an existing backend integration payload contains settings that
 * the flow builder graph cannot represent without dropping data on save.
 */
export function detectUnconvertibleFields(payload: Record<string, any> | null | undefined): ConversionIssue[] {
  if (!payload) return [];
  const issues: ConversionIssue[] = [];

  if (payload.conditionConfig && (payload.conditionConfig.enabled || (Array.isArray(payload.conditionConfig.rules) && payload.conditionConfig.rules.length > 0))) {
    issues.push({
      field: 'conditionConfig',
      reason: 'Conditions cannot be edited in the flow builder without losing rule definitions.',
    });
  }
  if (Array.isArray(payload.lookups) && payload.lookups.length > 0) {
    issues.push({
      field: 'lookups',
      reason: 'Lookup enrichments cannot be edited in the flow builder without losing lookup mappings.',
    });
  }
  if (Array.isArray(payload.lifecycleRules) && payload.lifecycleRules.length > 0) {
    issues.push({
      field: 'lifecycleRules',
      reason: 'Lifecycle rules cannot be edited in the flow builder without losing cancellation rules.',
    });
  }
  if (Array.isArray(payload.stages) && payload.stages.length > 0) {
    issues.push({
      field: 'stages',
      reason: 'Pipeline stages cannot be represented in the flow builder yet.',
    });
  }
  if (payload.preDeliveryChecks && Object.keys(payload.preDeliveryChecks).length > 0) {
    issues.push({
      field: 'preDeliveryChecks',
      reason: 'Pre-delivery checks cannot be edited in the flow builder.',
    });
  }
  if (Array.isArray(payload.responseRules) && payload.responseRules.length > 0) {
    issues.push({
      field: 'responseRules',
      reason: 'Response rules cannot be edited in the flow builder.',
    });
  }
  if (payload.deliveryFollowUp && payload.deliveryFollowUp.enabled) {
    issues.push({
      field: 'deliveryFollowUp',
      reason: 'Delivery follow-up rules cannot be edited in the flow builder.',
    });
  }
  if (payload.transformationMode === 'FIELD_MAPPING' || payload.transformation?.mappingDefinition) {
    issues.push({
      field: 'transformation.mappingDefinition',
      reason: 'Visual field mappings cannot be edited in the flow builder.',
    });
  }
  if (payload.requestPolicy && Object.keys(payload.requestPolicy).length > 0) {
    issues.push({
      field: 'requestPolicy',
      reason: 'Inbound request policy rules cannot be edited in the flow builder.',
    });
  }
  if (payload.communicationConfig && Object.keys(payload.communicationConfig).length > 0) {
    issues.push({
      field: 'communicationConfig',
      reason: 'Communication channel settings cannot be edited in the flow builder.',
    });
  }

  if (Array.isArray(payload.actions)) {
    payload.actions.forEach((action: any, idx: number) => {
      if (!action) return;
      const label = action.name || action.id || `Action ${idx + 1}`;
      if (action.kind === 'HL7_MLLP' || action.hl7Config) {
        issues.push({
          field: `actions[${idx}].hl7Config`,
          reason: `Destination "${label}" uses HL7 MLLP, which the flow builder cannot represent.`,
        });
      }
      if (action.transformation || action.transformationMode) {
        issues.push({
          field: `actions[${idx}].transformation`,
          reason: `Destination "${label}" has its own transformation that would be lost.`,
        });
      }
      if (Array.isArray(action.stages) && action.stages.length > 0) {
        issues.push({
          field: `actions[${idx}].stages`,
          reason: `Destination "${label}" has pipeline stages that cannot be edited here.`,
        });
      }
      if (Array.isArray(action.responseRules) && action.responseRules.length > 0) {
        issues.push({
          field: `actions[${idx}].responseRules`,
          reason: `Destination "${label}" has response rules that cannot be edited here.`,
        });
      }
    });
  }

  return issues;
}

/**
 * Checks whether a flow graph contains nodes that `flowToPayload` cannot save
 * back to the integration model without losing user edits.
 */
export function detectUnconvertibleFlowNodes(flowState: FlowState): NodeConversionIssue[] {
  const issues: NodeConversionIssue[] = [];
  for (const node of flowState.nodes) {
    if (node.type === 'filter') {
      issues.push({
        nodeId: node.id,
        nodeType: node.type,
        reason: 'Filter nodes cannot round-trip to the integration editor yet. Configure conditions in the step list.',
      });
    } else if (node.type === 'delay') {
      issues.push({
        nodeId: node.id,
        nodeType: node.type,
        reason: 'Delay nodes cannot round-trip to the integration editor yet. Configure timing in the step list.',
      });
    }
  }
  const reqTransforms = flowState.nodes.filter(
    (n) => n.type === 'transform' && (n.data as any).transformDirection === 'request'
  );
  if (reqTransforms.length > 1) {
    issues.push({
      nodeId: reqTransforms[1].id,
      nodeType: 'transform',
      reason: 'Only one request transform node can be saved back to the step list model.',
    });
  }
  return issues;
}

/**
 * Merges a flow-builder payload into the base integration payload, keeping
 * permanent destination IDs across reorders and stripping masked secrets.
 */
export function mergeFlowIntoBasePayload(
  basePayload: Record<string, any> | null | undefined,
  flowPayload: BackendIntegrationPayload
): BackendIntegrationPayload {
  const cleanedFlow = (stripMaskedSecrets(flowPayload) || {}) as BackendIntegrationPayload;
  if (!basePayload) return cleanedFlow;

  const baseActionsById = new Map<string, Record<string, any>>(
    (Array.isArray(basePayload.actions) ? basePayload.actions : [])
      .filter((a: any) => a?.id)
      .map((a: any) => [String(a.id), a])
  );

  const mergedActions = Array.isArray(cleanedFlow.actions)
    ? cleanedFlow.actions.map((action) => {
        if (!action.id || !baseActionsById.has(action.id)) return action;
        const baseAction = stripMaskedSecrets(baseActionsById.get(action.id)) as Record<string, any>;
        return { ...baseAction, ...action, id: action.id };
      })
    : cleanedFlow.actions;

  const cleanedBase = (stripMaskedSecrets({
    name: basePayload.name,
    type: basePayload.type,
    eventType: basePayload.eventType,
    direction: basePayload.direction,
    scope: basePayload.scope,
    isActive: basePayload.isActive,
    targetUrl: basePayload.targetUrl,
    httpMethod: basePayload.httpMethod,
    timeoutMs: basePayload.timeoutMs,
    retryCount: basePayload.retryCount,
    retryDelay: basePayload.retryDelay,
    rateLimits: basePayload.rateLimits,
    description: basePayload.description,
  }) || {}) as Record<string, any>;

  return {
    ...cleanedBase,
    ...cleanedFlow,
    ...(mergedActions ? { actions: mergedActions } : {}),
  } as BackendIntegrationPayload;
}
