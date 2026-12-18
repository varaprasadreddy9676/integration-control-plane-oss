'use strict';

jest.mock('../../../src/config', () => ({ security: {}, worker: {}, stages: {} }));
jest.mock('../../../src/processor/delivery-engine', () => ({ deliverSingleAction: jest.fn(async (...args) => ({ status: 'SUCCESS', logId: 'log-1', args })) }));

const { mapActionsToStages } = require('../../../src/stages/action-steps');
const { resolveActionDelay } = require('../../../src/utils/action-delay');
const { executeDeps } = require('../../../src/stages/executor');
const { deliverSingleAction } = require('../../../src/processor/delivery-engine');
const { previewActionsAsSteps } = require('../../../src/stages/actions-converter');

describe('legacy actions mapped to steps', () => {
  it('keeps the integration unchanged and maps conditions, sends, and the exact resolved delay', () => {
    const integration = { id: 'i1', targetUrl: 'https://default.example.test', actionDelayMs: 1250, actions: [
      { name: 'WhatsApp', targetUrl: 'https://wa.example.test', condition: "eventType === 'REMINDER'" },
      { name: 'SMS', targetUrl: 'https://sms.example.test' },
    ] };
    const before = structuredClone(integration);
    const stages = mapActionsToStages(integration, resolveActionDelay(integration, 10000));
    expect(integration).toEqual(before);
    expect(stages.map((stage) => stage.id)).toEqual(['action_1_condition', 'action_1_send', 'action_2_send']);
    expect(stages[0].runner.config.else).toBe('goto:action_2_send');
    expect(stages[2].runner.config.delay.afterMilliseconds).toBe(1250);
    expect(stages[2].runner.config.actionIndex).toBe(1);
  });

  it('does not introduce a delay when the resolved legacy delay is zero', () => {
    const stages = mapActionsToStages({ actions: [{ targetUrl: 'https://a.test' }, { targetUrl: 'https://b.test' }] }, 0);
    expect(stages[1].runner.config.delay).toBeUndefined();
  });

  it('previews the legacy action to step diff without changing the opt-in default or exposing URL secrets', () => {
    const integration = {
      id: 'fixture-1', name: 'Fixture', targetUrl: 'https://default.example.test/send?token=hidden-value',
      actions: [
        { name: 'Create', httpMethod: 'POST', targetUrl: 'https://api.example.test/create?token=hidden-value', customHeaders: { 'X-Partner': 'private-value' } },
        { name: 'Notify', httpMethod: 'PATCH', targetUrl: 'https://api.example.test/notify', condition: "eventType === 'NEW'" },
      ],
    };
    const preview = previewActionsAsSteps(integration, 900);
    expect(preview).toMatchObject({ optIn: false, defaultRemainsActions: true, actionCount: 2, stepCount: 3 });
    expect(preview.before[0]).toMatchObject({ target: 'api.example.test', headers: ['X-Partner'], delayAfterMs: 900 });
    expect(preview.after.map((step) => step.type)).toEqual(['send', 'condition', 'send']);
    expect(preview.after[0].headers).toEqual(['X-Partner']);
    expect(preview.after[2]).toMatchObject({ method: 'PATCH', delayAfterMs: 900 });
    expect(JSON.stringify(preview)).not.toContain('hidden-value');
    expect(JSON.stringify(preview)).not.toContain('private-value');
  });

  it('does not persist action header values in generated stage configuration', () => {
    const integration = { actions: [{ targetUrl: 'https://partner.test', customHeaders: { 'X-Partner-Token': 'secret-value' } }] };
    const stages = mapActionsToStages(integration);
    expect(JSON.stringify(stages)).not.toContain('secret-value');
    expect(stages[0].runner.config.target.headers).toBeUndefined();
  });

  it('uses the same action delivery core and per-action log path without an inline pause', async () => {
    const integration = { id: 'i1', orgId: 4, actions: [{ name: 'SMS', targetUrl: 'https://sms.example.test', httpMethod: 'POST' }] };
    const action = integration.actions[0];
    const result = await executeDeps().sendDelivery({
      actionIndex: 0, integration, url: action.targetUrl, method: 'POST', body: { text: 'same payload' },
      orgId: 4, eventId: 'e1', eventType: 'REMINDER', traceId: 'trace-1', parentDeliveryId: 'parent-1',
      triggerType: 'EVENT', idempotencyKey: 'stable-key',
    });
    expect(result.status).toBe('SUCCESS');
    expect(deliverSingleAction).toHaveBeenCalledWith(integration, action, expect.objectContaining({ payload: { text: 'same payload' } }), 0, 0, 'trace-1', null, expect.objectContaining({ parentDeliveryId: 'parent-1', extraHeaders: { 'Idempotency-Key': 'stable-key' } }));
  });

  // Issue #16: a deferred send step names its destination by id, so a reorder cannot redirect it.
  describe('destination ids in actions-as-steps', () => {
    const a = { id: 'act_aaaaaaaaaaaa', name: 'A', targetUrl: 'https://a.example.test', httpMethod: 'POST' };
    const b = { id: 'act_bbbbbbbbbbbb', name: 'B', targetUrl: 'https://b.example.test', httpMethod: 'POST' };
    const send = (integration, extra) => executeDeps().sendDelivery({
      integration, url: 'https://a.example.test', method: 'POST', body: {}, orgId: 4, eventId: 'e1', eventType: 'REMINDER',
      traceId: 'trace-1', parentDeliveryId: 'parent-1', triggerType: 'EVENT', ...extra,
    });

    it('generated send steps carry the destination id', () => {
      const stages = mapActionsToStages({ actions: [a, b] });
      expect(stages.map((stage) => stage.runner.config.actionId)).toEqual([a.id, b.id]);
    });

    it('sends to the destination named by the step after a reorder, and logs its new position', async () => {
      deliverSingleAction.mockClear();
      await send({ id: 'i1', orgId: 4, actions: [b, a] }, { actionIndex: 0, actionId: a.id });
      expect(deliverSingleAction.mock.calls[0][1]).toBe(a);
      expect(deliverSingleAction.mock.calls[0][4]).toBe(1);
    });

    it('does not send when the destination was removed', async () => {
      deliverSingleAction.mockClear();
      await expect(send({ id: 'i1', orgId: 4, actions: [b] }, { actionIndex: 0, actionId: a.id })).rejects.toMatchObject({ code: 'ACTION_MISSING', message: 'Destination was removed' });
      expect(deliverSingleAction).not.toHaveBeenCalled();
    });

    it('a step saved before ids existed is blocked when two destinations cannot be told apart', async () => {
      deliverSingleAction.mockClear();
      await expect(send({ id: 'i1', orgId: 4, actions: [b, a] }, { actionIndex: 0 })).rejects.toMatchObject({ code: 'ACTION_MISSING' });
      expect(deliverSingleAction).not.toHaveBeenCalled();
    });

    it('a step saved before ids existed still resolves by unique name and unchanged URL', async () => {
      deliverSingleAction.mockClear();
      await send({ id: 'i1', orgId: 4, actions: [b, a] }, { actionIndex: 0, actionName: 'A' });
      expect(deliverSingleAction.mock.calls[0][1]).toBe(a);
    });
  });
});
