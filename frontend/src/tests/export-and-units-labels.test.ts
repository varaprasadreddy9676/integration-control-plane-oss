import { describe, it, expect } from 'vitest';
import { exportDoneMessage, groupingUnit, unitLabel } from '../features/logs/utils/countUnits';

describe('units (issue #20)', () => {
  it('names each unit', () => {
    expect(unitLabel('messages')).toBe('Messages');
    expect(unitLabel('destination_deliveries')).toBe('Destination deliveries');
    expect(unitLabel('attempts')).toBe('Attempts');
    expect(unitLabel(undefined)).toBe('');
  });
  it('a grouping is a unit', () => {
    expect(groupingUnit('message')).toBe('messages');
    expect(groupingUnit('destination')).toBe('destination_deliveries');
    expect(groupingUnit('attempt')).toBe('attempts');
  });
});

describe('what an export says when it finishes', () => {
  it('quotes the server count', () => {
    expect(exportDoneMessage(4000, 'deliveries')).toBe('Downloaded 4,000 deliveries');
    expect(exportDoneMessage(1, 'deliveries')).toBe('Downloaded 1 delivery');
    expect(exportDoneMessage(0, 'mappings')).toBe('Downloaded 0 mappings');
  });
  it('says only "Downloaded" until the server supplies a number', () => {
    expect(exportDoneMessage(null)).toBe('Downloaded');
    expect(exportDoneMessage(undefined)).toBe('Downloaded');
    expect(exportDoneMessage(Number.NaN)).toBe('Downloaded');
  });
});
