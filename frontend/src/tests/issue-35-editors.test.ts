import { describe, expect, it } from 'vitest';
import {
  buildOutboundSteps,
  buildInboundSteps,
  buildScheduledDataSteps,
  buildScheduledScriptSteps,
  buildHl7SendStepSummary,
} from '../features/editors/editorModels';
import { computeNextRuns } from '../features/editors/scheduleRuns';
import { parseHl7Message, redactHl7RawMessage, describeHl7Outcome } from '../features/editors/hl7EditorUtils';
import {
  buildScriptVarRows,
  applyScriptVarChange,
  buildEnvVarDraftPayload,
} from '../features/editors/scriptJobVariables';
import {
  detectUnconvertibleFields,
  detectUnconvertibleFlowNodes,
  mergeFlowIntoBasePayload,
} from '../features/flowBuilder/state/roundTripGuard';
import { payloadToFlow } from '../features/flowBuilder/state/payloadToFlow';
import { flowToPayload } from '../features/flowBuilder/state/flowToPayload';

describe('Issue #35 editor shared models & round-trip safety', () => {
  it('builds outbound steps in order and keeps timing/retry/rate limit as destination policies', () => {
    const steps = buildOutboundSteps({
      name: 'Order webhook',
      eventType: 'ORDER_CREATED',
      scope: 'INCLUDE_CHILDREN',
      conditionConfig: { enabled: true, rules: [{ field: 'status', operator: 'eq', value: 'OPEN' }] },
      lookups: [{ name: 'facilityMap' }],
      transformationMode: 'SCRIPT',
      transformation: { script: 'return payload;' },
      actions: [
        {
          id: 'act_Alpha1111111',
          name: 'Warehouse',
          kind: 'HTTP',
          targetUrl: 'https://warehouse.example.test/hook',
          timeoutMs: 8000,
          retryCount: 3,
          rateLimits: { enabled: true, maxRequests: 50, windowSeconds: 60 },
        },
        {
          id: 'act_Beta22222222',
          name: 'Billing',
          kind: 'HTTP',
          targetUrl: 'https://billing.example.test/hook',
          timeoutMs: 5000,
          retryCount: 1,
        },
      ],
      deliveryFollowUp: { enabled: true },
    });

    expect(steps.map((s) => s.id)).toEqual([
      'event-scope',
      'conditions-lookups',
      'shape',
      'destination-auth',
      'send',
      'after-sending',
    ]);
    // Timing, retry, rate limit must live on the destination as policies, NOT as standalone steps.
    const stepLabels = steps.map((s) => s.name.toLowerCase());
    expect(stepLabels.join(' ')).not.toContain('retry');
    expect(stepLabels.join(' ')).not.toContain('rate limit');
    expect(stepLabels.join(' ')).not.toContain('timing');
    const destStep = steps.find((s) => s.id === 'destination-auth');
    expect(destStep?.policies?.some((p) => p.includes('8000') || p.includes('8s'))).toBe(true);
    expect(destStep?.policies?.some((p) => p.toLowerCase().includes('retry'))).toBe(true);
    expect(destStep?.policies?.some((p) => p.toLowerCase().includes('50/60'))).toBe(true);
    // Parallel destinations expose independent identities.
    expect(destStep?.destinations?.map((d) => d.id)).toEqual(['act_Alpha1111111', 'act_Beta22222222']);
  });

  it('builds inbound steps with separate caller and partner trust boundaries', () => {
    const steps = buildInboundSteps({
      name: 'Lab intake',
      type: 'LAB_ORDER_IN',
      inboundAuthType: 'API_KEY',
      outgoingAuthType: 'BEARER',
      targetUrl: 'https://partner.example.test/orders',
      requestTransformation: { mode: 'SCRIPT', script: 'return payload;' },
      responseTransformation: { mode: 'SCRIPT', script: 'return response;' },
    });

    expect(steps.map((s) => s.id)).toEqual([
      'endpoint',
      'caller-auth',
      'request-mapping',
      'target-call',
      'response-to-caller',
    ]);
    expect(steps.find((s) => s.id === 'caller-auth')?.trustBoundary).toBe('caller');
    expect(steps.find((s) => s.id === 'target-call')?.trustBoundary).toBe('partner');
  });

  it('builds scheduled data job steps with query duration, rows read vs previewed, timezone, and next 3 runs', () => {
    const now = new Date('2026-12-20T00:00:00.000Z');
    const nextRuns = computeNextRuns(
      { type: 'CRON', expression: '0 9 * * *', timezone: 'UTC' },
      3,
      now
    );
    expect(nextRuns).toHaveLength(3);
    expect(nextRuns[0]).toContain('2026-12-20T09:00');

    const steps = buildScheduledDataSteps(
      {
        dataSource: { type: 'SQL', query: 'SELECT * FROM orders' },
        destination: { type: 'HTTP_API', targetUrl: 'https://partner.example.test/export' },
        schedule: { type: 'CRON', expression: '0 9 * * *', timezone: 'Asia/Kolkata' },
      },
      { durationMs: 142, rowsRead: 250, rowsPreviewed: 10 },
      now
    );
    expect(steps.map((s) => s.id)).toEqual([
      'source',
      'query',
      'sample-rows',
      'shape',
      'destination',
      'schedule',
    ]);
    const sampleStep = steps.find((s) => s.id === 'sample-rows');
    expect(sampleStep?.value).toContain('250');
    expect(sampleStep?.value).toContain('10');
    expect(sampleStep?.elapsedMs).toBe(142);
    expect(steps.find((s) => s.id === 'schedule')?.value).toContain('Asia/Kolkata');
  });

  it('builds scheduled script job steps with Unset / Stored / Replaced variable states (never a mask)', () => {
    let rows = buildScriptVarRows(
      [{ key: 'API_KEY', hasValue: true }],
      [{ key: 'NEW_SECRET', state: 'replaced' }]
    );
    expect(rows.find((r) => r.key === 'API_KEY')?.state).toBe('stored');
    expect(rows.find((r) => r.key === 'NEW_SECRET')?.state).toBe('replaced');

    rows = applyScriptVarChange(rows, 'EMPTY_VAR', 'unset', '');
    expect(rows.find((r) => r.key === 'EMPTY_VAR')?.state).toBe('unset');

    // Masked strings must never be emitted as replacements.
    const payload = buildEnvVarDraftPayload([
      { key: 'API_KEY', state: 'stored', pendingValue: '********' },
      { key: 'OTHER_KEY', state: 'replaced', pendingValue: 'fresh-value' },
      { key: 'REMOVED_KEY', state: 'removed' },
    ]);
    expect(payload).toEqual([
      { key: 'OTHER_KEY', action: 'replace', value: 'fresh-value' },
      { key: 'REMOVED_KEY', action: 'remove' },
    ]);

    const steps = buildScheduledScriptSteps({
      runtime: 'NODE_PROCESS',
      script: 'module.exports = async () => ({});',
      schedule: { type: 'INTERVAL', intervalMs: 3600000 },
      depsStatus: 'installed',
    }, rows);
    expect(steps.map((s) => s.id)).toEqual([
      'runtime',
      'script',
      'connections-variables',
      'schedule',
      'run-output',
    ]);
  });

  it('parses and redacts HL7 messages and shows transport result and ACK separately without fictional HTTP 200', () => {
    const raw =
      'MSH|^~\\&|SENDER|CLINIC|RECV|HOSP|202612201200||ORU^R01|CTRL12345|P|2.5\r' +
      'PID|1||MRN99999^^^HOSP||Doe^Jane||19900101|F|||123 Main St^^City^ST^10001||555-0100\r' +
      'MSA|AA|CTRL12345|Accepted';
    const parsed = parseHl7Message(raw);
    expect(parsed?.messageControlId).toBe('CTRL12345');
    expect(parsed?.segments.length).toBe(3);

    const redacted = redactHl7RawMessage(raw);
    expect(redacted).not.toContain('MRN99999');
    expect(redacted).not.toContain('Doe^Jane');
    expect(redacted).not.toContain('19900101');
    expect(redacted).not.toContain('555-0100');
    expect(redacted).toContain('CTRL12345');

    const outcome = describeHl7Outcome({
      responseStatus: 200, // legacy fictional HTTP 200 must NOT be surfaced as HTTP 200
      metadata: { hl7: { ackCode: 'AA', accepted: true, messageControlId: 'CTRL12345' } },
    });
    expect(outcome.transportResult).toBe('Delivered over MLLP');
    expect(outcome.ackResult).toBe('AA · Accepted');
    expect(outcome.transportResult).not.toContain('200');
    expect(outcome.ackResult).not.toContain('200');

    const step = buildHl7SendStepSummary({
      name: 'RIS HL7 feed',
      hl7Config: { host: 'mllp.example.test', port: 2575 },
    });
    expect(step.protocol).toBe('HL7_MLLP');
    expect(step.value).toContain('mllp.example.test:2575');
  });

  it('blocks flow builder round-trip when advanced fields or unconvertible nodes exist', () => {
    const complexPayload = {
      name: 'Complex outbound',
      direction: 'OUTBOUND' as const,
      orgId: 7,
      type: 'ORDER_CREATED',
      conditionConfig: { enabled: true, rules: [{ field: 'status', operator: 'eq', value: 'OPEN' }] },
      lookups: [{ name: 'facilityMap' }],
      actions: [
        {
          id: 'act_Alpha1111111',
          name: 'HL7 Feed',
          kind: 'HL7_MLLP',
          hl7Config: { host: 'mllp.example.test', port: 2575 },
        },
      ],
    };
    const issues = detectUnconvertibleFields(complexPayload as any);
    expect(issues.length).toBeGreaterThanOrEqual(3);
    expect(issues.some((i) => i.field === 'conditionConfig')).toBe(true);
    expect(issues.some((i) => i.field === 'lookups')).toBe(true);
    expect(issues.some((i) => i.field.includes('actions'))).toBe(true);

    const flowWithUnsupportedNode = {
      ...payloadToFlow({
        name: 'Simple',
        direction: 'OUTBOUND',
        orgId: 7,
        type: 'ORDER_CREATED',
        isActive: true,
        targetUrl: 'https://partner.example.test/hook',
      }),
      nodes: [
        { id: 'trigger-1', type: 'trigger' as const, position: { x: 0, y: 0 }, data: { nodeType: 'trigger' as const, label: 'T', isValid: true, triggerType: 'OUTBOUND_EVENT' as const, eventName: 'ORDER_CREATED' } },
        { id: 'filter-1', type: 'filter' as const, position: { x: 100, y: 0 }, data: { nodeType: 'filter' as const, label: 'F', isValid: true, conditions: [], matchMode: 'all' as const } },
        { id: 'integration-1', type: 'integration' as const, position: { x: 200, y: 0 }, data: { nodeType: 'integration' as const, label: 'I', isValid: true, url: 'https://partner.example.test/hook', method: 'POST' as const } },
      ],
    };
    const nodeIssues = detectUnconvertibleFlowNodes(flowWithUnsupportedNode);
    expect(nodeIssues.some((i) => i.nodeId === 'filter-1')).toBe(true);
  });

  it('keeps permanent destination ids after reorder in flow builder round-trip and strips masked secrets', () => {
    const base = {
      name: 'Order fan-out',
      direction: 'OUTBOUND' as const,
      orgId: 7,
      type: 'ORDER_CREATED',
      isActive: true,
      outgoingAuthType: 'BEARER' as const,
      outgoingAuthConfig: { token: '********' },
      actions: [
        { id: 'act_Alpha1111111', name: 'Warehouse', targetUrl: 'https://warehouse.example.test/hook', httpMethod: 'POST' as const },
        { id: 'act_Beta22222222', name: 'Billing', targetUrl: 'https://billing.example.test/hook', httpMethod: 'POST' as const },
      ],
    };
    const flow = payloadToFlow(base);
    const multiNode = flow.nodes.find((n) => n.type === 'multiAction');
    expect(multiNode).toBeTruthy();
    const reversedActions = [...(multiNode!.data as any).actions].reverse();
    const reorderedFlow = {
      ...flow,
      nodes: flow.nodes.map((n) =>
        n.id === multiNode!.id ? { ...n, data: { ...n.data, actions: reversedActions } } : n
      ),
    };
    const nextPayload = flowToPayload(reorderedFlow, 7);
    const merged = mergeFlowIntoBasePayload(base, nextPayload);
    expect(merged.actions?.map((a) => ({ id: a.id, name: a.name }))).toEqual([
      { id: 'act_Beta22222222', name: 'Billing' },
      { id: 'act_Alpha1111111', name: 'Warehouse' },
    ]);
    // Never round-trip masked secrets!
    expect(JSON.stringify(merged)).not.toContain('********');
  });
});
