import { describe, expect, it } from 'vitest';
import { flowToPayload } from '../features/flowBuilder/state/flowToPayload';
import { payloadToFlow } from '../features/flowBuilder/state/payloadToFlow';
import type { BackendIntegrationPayload } from '../features/flowBuilder/state/flowTypes';

// Issue #15: the editors hand back the permanent destination id they were given, unchanged.
const base = {
  name: 'Partner feed',
  direction: 'OUTBOUND',
  orgId: 33,
  eventType: 'ORDER_CREATED',
  type: 'ORDER_CREATED',
  scope: 'INCLUDE_CHILDREN',
  outgoingAuthType: 'NONE',
} satisfies Partial<BackendIntegrationPayload>;

const saved = {
  ...base,
  actions: [
    { id: 'act_aaaaaaaaaaaa', name: 'Alpha', targetUrl: 'https://a.example.test', httpMethod: 'POST' },
    { id: 'act_bbbbbbbbbbbb', name: 'Beta', targetUrl: 'https://b.example.test', httpMethod: 'PUT' },
  ],
} as BackendIntegrationPayload;

describe('flow builder keeps destination ids', () => {
  it('opening a saved integration and saving it again returns the same ids in the same order', () => {
    const payload = flowToPayload(payloadToFlow(saved), 33);
    expect(payload.actions?.map((action) => action.id)).toEqual(['act_aaaaaaaaaaaa', 'act_bbbbbbbbbbbb']);
  });

  it('a destination added in the flow has no id yet, so the server gives it one', () => {
    const flow = payloadToFlow(saved);
    const node = flow.nodes.find((n) => n.type === 'multiAction');
    (node!.data as any).actions.push({ id: 'action-3', name: 'Gamma', enabled: true, url: 'https://c.example.test', method: 'POST' });
    const payload = flowToPayload(flow, 33);
    expect(payload.actions?.map((action) => action.id)).toEqual(['act_aaaaaaaaaaaa', 'act_bbbbbbbbbbbb', undefined]);
  });

  it('reordering in the flow reorders the ids with their destinations', () => {
    const flow = payloadToFlow(saved);
    const node = flow.nodes.find((n) => n.type === 'multiAction');
    (node!.data as any).actions.reverse();
    const payload = flowToPayload(flow, 33);
    expect(payload.actions?.map((action) => [action.id, action.name])).toEqual([
      ['act_bbbbbbbbbbbb', 'Beta'],
      ['act_aaaaaaaaaaaa', 'Alpha'],
    ]);
  });
});
