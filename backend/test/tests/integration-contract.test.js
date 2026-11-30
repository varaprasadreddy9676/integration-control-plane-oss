'use strict';

/**
 * The integration contract (src/services/integration-contract.js).
 *
 * One validator for both payload shapes: what a client may send, what it
 * defaults to, and one error envelope with field paths the form can highlight.
 */

const {
  normalizeCreatePayload,
  toCanonical,
  v2FieldsFor,
  assertParity,
  DEFAULT_METHOD,
  DEFAULT_AUTH_TYPE,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_RETRY_COUNT,
  DEFAULT_SCOPE,
} = require('../../src/services/integration-contract');

describe('normalizeCreatePayload — legacy payload', () => {
  const legacy = {
    name: 'Appointment → Scheduling',
    eventType: 'APPOINTMENT_CREATED',
    targetUrl: 'https://scheduling.example.test/hooks/appointments',
  };

  it('defaults everything a developer should not have to send', () => {
    const result = normalizeCreatePayload(legacy);

    expect(result.ok).toBe(true);
    expect(result.legacy).toMatchObject({
      httpMethod: DEFAULT_METHOD,
      outgoingAuthType: DEFAULT_AUTH_TYPE,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      retryCount: DEFAULT_RETRY_COUNT,
      scope: DEFAULT_SCOPE,
      isActive: true,
    });
  });

  it('produces the canonical value as well as the fields storage still reads', () => {
    const result = normalizeCreatePayload(legacy);

    expect(result.value).toEqual({
      name: 'Appointment → Scheduling',
      eventType: 'APPOINTMENT_CREATED',
      scope: DEFAULT_SCOPE,
      isActive: true,
      deliveries: [
        {
          target: { url: 'https://scheduling.example.test/hooks/appointments', method: 'POST', authType: 'NONE' },
        },
      ],
    });
    expect(result.legacy.targetUrl).toBe('https://scheduling.example.test/hooks/appointments');
    expect(result.legacy.type).toBe('APPOINTMENT_CREATED');
  });

  it('keeps explicit values instead of overriding them', () => {
    const result = normalizeCreatePayload({
      ...legacy,
      httpMethod: 'PUT',
      outgoingAuthType: 'BEARER',
      outgoingAuthConfig: { token: 'x' },
      timeoutMs: 5000,
      retryCount: 0,
      scope: 'ENTITY_ONLY',
      isActive: false,
    });

    expect(result.ok).toBe(true);
    expect(result.legacy).toMatchObject({
      httpMethod: 'PUT',
      outgoingAuthType: 'BEARER',
      timeoutMs: 5000,
      retryCount: 0,
      scope: 'ENTITY_ONLY',
      isActive: false,
    });
    expect(result.legacy.outgoingAuthConfig).toEqual({ token: 'x' });
  });
});

describe('normalizeCreatePayload — v2 deliveries', () => {
  it('reads the first delivery as the target and maps it to the legacy fields', () => {
    const result = normalizeCreatePayload({
      name: 'Order → Fulfilment',
      eventType: 'ORDER_CREATED',
      deliveries: [
        {
          target: {
            url: 'https://fulfilment.example.test/orders',
            method: 'PUT',
            authType: 'API_KEY',
            authConfig: { headerName: 'X-Key', value: '***' },
          },
          retryPolicy: { retries: 5 },
        },
      ],
    });

    expect(result.ok).toBe(true);
    expect(result.value.deliveries).toHaveLength(1);
    expect(result.value.deliveries[0].target).toMatchObject({ method: 'PUT', authType: 'API_KEY' });
    expect(result.value.deliveries[0].retryPolicy).toEqual({ retries: 5 });
    expect(result.legacy).toMatchObject({
      targetUrl: 'https://fulfilment.example.test/orders',
      httpMethod: 'PUT',
      outgoingAuthType: 'API_KEY',
      outgoingAuthConfig: { headerName: 'X-Key', value: '***' },
    });
  });

  it('accepts a multi-action integration with no integration-level target', () => {
    const result = normalizeCreatePayload({
      name: 'Multi',
      eventType: 'ORDER_CREATED',
      actions: [{ name: 'First', targetUrl: 'https://a.example.test' }],
    });

    expect(result.ok).toBe(true);
    expect(result.value.deliveries).toEqual([]);
    expect(result.value.actions).toHaveLength(1);
  });
});

describe('normalizeCreatePayload — several deliveries', () => {
  it('refuses them instead of keeping the first and dropping the rest', () => {
    const result = normalizeCreatePayload({
      name: 'Two partners',
      eventType: 'ORDER_CREATED',
      deliveries: [
        { target: { url: 'https://a.example/hook' } },
        { target: { url: 'https://b.example/hook' } },
      ],
    });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('VALIDATION_ERROR');
    expect(result.fields.deliveries).toMatch(/one delivery per request/);
  });

  it('accepts exactly one', () => {
    const result = normalizeCreatePayload({
      name: 'One partner',
      eventType: 'ORDER_CREATED',
      deliveries: [{ target: { url: 'https://a.example/hook' } }],
    });

    expect(result.ok).toBe(true);
  });
});

describe('normalizeCreatePayload — explicit null timing', () => {
  it('treats null and empty timing as not given, so the defaults apply', () => {
    const result = normalizeCreatePayload({
      name: 'X',
      eventType: 'E',
      targetUrl: 'https://a.example/hook',
      timeoutMs: null,
      retryCount: '',
    });

    expect(result.legacy.timeoutMs).toBe(30000);
    expect(result.legacy.retryCount).toBe(3);
  });
});

describe('idempotencyFingerprint', () => {
  const { idempotencyFingerprint } = require('../../src/services/integration-contract');

  it('is the same for the same request whatever the key order, and ignores the key itself', () => {
    const a = idempotencyFingerprint({ name: 'X', eventType: 'E', idempotencyKey: 'k1' });
    const b = idempotencyFingerprint({ eventType: 'E', name: 'X', idempotencyKey: 'k2' });
    expect(a).toBe(b);
  });

  it('differs when the request differs', () => {
    expect(idempotencyFingerprint({ name: 'X' })).not.toBe(idempotencyFingerprint({ name: 'Y' }));
  });
});

describe('normalizeCreatePayload — one error envelope', () => {
  it('reports each missing required field by path', () => {
    const result = normalizeCreatePayload({});

    expect(result.ok).toBe(false);
    expect(result.code).toBe('VALIDATION_ERROR');
    expect(result.fields).toMatchObject({
      name: 'Name is required',
      eventType: 'Event type is required',
      targetUrl: 'Target URL is required',
    });
    expect(result.error).toBe('Name is required');
  });

  it('names the delivery path when the payload uses v2', () => {
    const result = normalizeCreatePayload({ name: 'x', eventType: 'Y', deliveries: [{ target: {} }] });

    expect(result.ok).toBe(false);
    expect(result.fields['deliveries[0].target.url']).toBe('Target URL is required');
  });

  it('rejects a URL without a scheme', () => {
    const result = normalizeCreatePayload({ name: 'x', eventType: 'Y', targetUrl: 'scheduling.example.test' });

    expect(result.fields.targetUrl).toBe('Target URL must start with http:// or https://');
  });

  it('rejects an unsupported method', () => {
    const result = normalizeCreatePayload({
      name: 'x',
      eventType: 'Y',
      targetUrl: 'https://a.example.test',
      httpMethod: 'TRACE',
    });

    expect(result.fields.httpMethod).toMatch(/HTTP method is one of/);
  });

  it('treats a non-object body as an empty one instead of throwing', () => {
    expect(normalizeCreatePayload(null).ok).toBe(false);
    expect(normalizeCreatePayload('nope').ok).toBe(false);
  });
});

describe('toCanonical — the v2 shape of a stored integration', () => {
  const stored = {
    id: 'int-1',
    name: 'Appointments',
    eventType: 'APPOINTMENT_CREATED',
    scope: 'INCLUDE_CHILDREN',
    isActive: true,
    targetUrl: 'https://scheduling.example.test/hooks',
    httpMethod: 'PUT',
    outgoingAuthType: 'BEARER',
    outgoingAuthConfig: { token: '***' },
    stages: [{ id: 'build', hook: 'before_send' }],
  };

  it('derives one delivery from the legacy fields', () => {
    const canonical = toCanonical(stored);

    expect(canonical).toMatchObject({
      schemaVersion: 2,
      name: 'Appointments',
      eventType: 'APPOINTMENT_CREATED',
      scope: 'INCLUDE_CHILDREN',
      isActive: true,
    });
    expect(canonical.deliveries).toEqual([
      {
        target: {
          url: 'https://scheduling.example.test/hooks',
          method: 'PUT',
          authType: 'BEARER',
          authConfig: { token: '***' },
        },
        stages: [{ id: 'build', hook: 'before_send' }],
      },
    ]);
  });

  it('derives one delivery per action for a multi-action integration', () => {
    const canonical = toCanonical({
      ...stored,
      targetUrl: undefined,
      stages: [],
      actions: [
        { name: 'Schedule', targetUrl: 'https://a.example.test', httpMethod: 'POST', stages: [{ id: 'a1' }] },
        { name: 'Notify', targetUrl: 'https://b.example.test', httpMethod: 'POST', stages: [] },
      ],
    });

    expect(canonical.deliveries).toHaveLength(2);
    expect(canonical.deliveries[0]).toMatchObject({ name: 'Schedule', target: { url: 'https://a.example.test' } });
    expect(canonical.deliveries[1]).toMatchObject({ name: 'Notify', target: { url: 'https://b.example.test' } });
  });

  it('is deterministic: the same document yields the same shape', () => {
    expect(toCanonical(stored)).toEqual(toCanonical(stored));
  });

  it('writes only the version and deliveries beside the legacy fields', () => {
    expect(Object.keys(v2FieldsFor(stored)).sort()).toEqual(['deliveries', 'schemaVersion']);
  });
});

describe('assertParity — the stored v2 shape still describes the legacy fields', () => {
  const stored = {
    name: 'Appointments',
    eventType: 'APPOINTMENT_CREATED',
    targetUrl: 'https://scheduling.example.test/hooks',
    httpMethod: 'POST',
    outgoingAuthType: 'NONE',
    stages: [{ id: 'build' }],
  };
  const dualWritten = { ...stored, ...v2FieldsFor(stored) };

  it('accepts a document written by create or update', () => {
    expect(assertParity(dualWritten)).toEqual({ ok: true, differences: [] });
  });

  it('names the field that drifted', () => {
    const drifted = { ...dualWritten, targetUrl: 'https://elsewhere.example.test' };
    const result = assertParity(drifted);

    expect(result.ok).toBe(false);
    expect(result.differences).toContain(
      'deliveries[0].target.url: stored https://scheduling.example.test/hooks, derived https://elsewhere.example.test'
    );
  });

  it('reports a missing shape and a step-count change', () => {
    expect(assertParity(stored).differences).toEqual(['deliveries is missing']);

    const fewerStages = { ...dualWritten, stages: [] };
    expect(assertParity(fewerStages).differences).toContain('deliveries[0].stages: stored 1, derived 0');
  });

  it('round-trips a v2 create payload through the legacy fields', () => {
    const v2 = {
      name: 'Orders',
      eventType: 'ORDER_CREATED',
      deliveries: [
        { target: { url: 'https://fulfilment.example.test/orders', method: 'PUT', authType: 'NONE' }, stages: [] },
      ],
    };
    const created = normalizeCreatePayload(v2);

    expect(created.ok).toBe(true);
    expect(v2FieldsFor(created.legacy).deliveries).toEqual(v2.deliveries);
    expect(assertParity({ ...created.legacy, ...v2FieldsFor(created.legacy) }).ok).toBe(true);
  });
});
