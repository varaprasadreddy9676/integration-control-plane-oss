import { describe, expect, it } from 'vitest';
import { EVENT_TYPE_ID_PATTERN, inferFieldsFromSample } from '../features/events/routes/EventTypeEditorModal';

describe('event type editor', () => {
  it('reads fields from a pasted sample payload, including nested ones', () => {
    expect(
      inferFieldsFromSample({ orderId: 'SO-1', total: 12.5, paid: true, items: [{ sku: 'A' }], shipping: { city: 'Berlin' } })
    ).toEqual([
      { path: 'orderId', type: 'string', description: '', example: 'SO-1' },
      { path: 'total', type: 'number', description: '', example: '12.5' },
      { path: 'paid', type: 'boolean', description: '', example: 'true' },
      { path: 'items', type: 'array', description: '', example: '' },
      { path: 'shipping.city', type: 'string', description: '', example: 'Berlin' },
    ]);
  });

  it('accepts the event names real systems send', () => {
    for (const name of ['order.created', 'ORDER_PLACED', 'payment-failed', 'crm:contact.updated']) expect(EVENT_TYPE_ID_PATTERN.test(name)).toBe(true);
    for (const name of ['', '.hidden', 'has space', 'a/b']) expect(EVENT_TYPE_ID_PATTERN.test(name)).toBe(false);
  });
});

describe('validateEventTypeForm', () => {
  it('requires an event type ID in a safe format and a label', async () => {
    const { validateEventTypeForm } = await import('../features/events/routes/EventTypeEditorModal');
    expect(validateEventTypeForm({ eventType: '', label: '' })).toEqual({ eventType: 'Event type ID is required', label: 'Label is required' });
    expect(validateEventTypeForm({ eventType: 'bad id!', label: 'x' }).eventType).toMatch(/^Use letters/);
    expect(validateEventTypeForm({ eventType: 'order.created', label: 'Order placed' })).toEqual({});
  });
});
