import { describe, expect, it } from 'vitest';
import { nextWaitOccurrences } from '../features/stages/components/delivery-tab/waitPreview';

describe('wait occurrence preview', () => {
  it('shows the next five future local-time occurrences in the selected timezone', () => {
    const now = new Date('2026-01-01T12:00:00.000Z');
    expect(nextWaitOccurrences({ untilTime: '15:30', timezone: 'UTC' }, now).map((date) => date.toISOString())).toEqual([
      '2026-01-01T15:30:00.000Z',
      '2026-01-02T15:30:00.000Z',
      '2026-01-03T15:30:00.000Z',
      '2026-01-04T15:30:00.000Z',
      '2026-01-05T15:30:00.000Z',
    ]);
  });

  it('previews a send-window opening and leaves recipient/org zones unresolved', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    expect(nextWaitOccurrences({ window: { start: '09:00' }, timezone: 'Asia/Kolkata' }, now)).toHaveLength(5);
    expect(nextWaitOccurrences({ untilTime: '09:00', timezone: 'org' }, now)).toEqual([]);
  });
});
