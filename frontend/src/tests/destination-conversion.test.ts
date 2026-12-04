import { describe, expect, it } from 'vitest';
import { destinationToSingle, singleToDestinations } from '../features/integrations/routes/integrationDetail/utils/destinationConversion';

describe('destination conversion', () => {
  const delivery = {
    targetUrl: 'https://example.test/orders',
    httpMethod: 'PUT',
    outgoingAuthType: 'BEARER',
    outgoingAuthConfig: { token: 'kept' },
    transformationMode: 'SCRIPT',
    transformation: { mode: 'SCRIPT', script: 'return { id: payload.id };', mappingDefinition: { version: 1, rows: [] } },
    stages: [{ id: 'before', hook: 'before_send' }, { id: 'failed', hook: 'on_failure' }],
    send: { bindings: { fields: { token: '{{ stages.token.output.value }}' } } },
  };

  it('one card to two cards keeps delivery settings and stages on the first destination', () => {
    const converted = singleToDestinations({ name: 'Orders', ...delivery });
    expect(converted.actions).toEqual([{ kind: 'HTTP', name: 'Orders destination', ...delivery }]);
    expect(converted.targetUrl).toBeUndefined();
  });

  it('two cards to one card restores the first destination and returns the single payload shape', () => {
    const converted = destinationToSingle({ name: 'Orders', actions: [{ kind: 'HTTP', name: 'ERP', ...delivery }, { name: 'Chat' }] });
    expect(converted).toMatchObject({ name: 'Orders', ...delivery, actions: [] });
    expect(Object.prototype.hasOwnProperty.call(converted, 'targetUrl')).toBe(true);
  });
});
