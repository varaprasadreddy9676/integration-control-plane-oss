import { describe, expect, it } from 'vitest';
import { ACTION_LABELS, DISABLE_WARNING, cancelPreviewLine, capWarning, holdingLabel, keepsLine } from '../features/integrations/utils/holdStatus';

const held = { waiting: 18, cap: 10000, ttlHours: 168, nearCap: false, full: false };

describe('hold status words (issue #33)', () => {
  it('says the integration is holding and how many are waiting', () => {
    expect(holdingLabel(18)).toBe('Holding new sends · 18 waiting');
    expect(holdingLabel(undefined)).toBe('Holding new sends · 0 waiting');
  });
  it('only promises what is enforced: the limit and the time', () => {
    expect(keepsLine(held)).toBe('Up to 10,000 events are kept for 7 days. Events beyond that are not stored.');
    expect(keepsLine({ cap: 5, ttlHours: 36 })).toMatch(/36 hours/);
    expect(keepsLine(held)).not.toMatch(/nothing is lost/i);
  });
  it('warns near and at the cap, and says nothing when there is room', () => {
    expect(capWarning(held)).toBe('');
    expect(capWarning({ ...held, waiting: 8000, nearCap: true })).toBe('Nearly full: 8,000 of 10,000 held.');
    expect(capWarning({ ...held, waiting: 10000, nearCap: true, full: true })).toMatch(/Full: .* New events are not being stored/);
  });
  it('previews what cancelling discards', () => {
    expect(cancelPreviewLine({ ...held, waiting: 3, byEventType: [{ eventType: 'ORDER_CREATED', count: 2 }, { eventType: 'ORDER_UPDATED', count: 1 }] }))
      .toBe('This discards 3 held events (2 ORDER_CREATED, 1 ORDER_UPDATED). They will not be sent. A record of the cancellation is kept.');
  });
  it('names hold, send, cancel, disable and enable as separate actions', () => {
    expect(ACTION_LABELS).toEqual({ hold: 'Hold new sends', sendHeld: 'Send held now', cancelHeld: 'Cancel held', disable: 'Disable', enable: 'Enable' });
    expect(DISABLE_WARNING).toMatch(/dropped, not held/);
  });
});
