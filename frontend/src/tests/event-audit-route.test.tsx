import { describe, expect, it } from 'vitest';
import { dayRange, testEventsPayload, validateTestEvents } from '../features/events/routes/EventAuditRoute';

const form = { orgId: 5, orgUnitRid: 7, phone: '', mrn: '', datetime: '', createdAt: '', limit: null, randomizeDates: false, randomDaysBack: 7, randomDaysForward: null, eventTypes: [] };

describe('event audit rules', () => {
  it('only filters by date when both days are typed in full', () => {
    expect(dayRange('2026-01-01', '2026-01-31')).toEqual(['2026-01-01', '2026-01-31']);
    expect(dayRange('2026-01-01', '')).toBeNull();
    expect(dayRange('1/1/26', '2026-01-31')).toBeNull();
  });

  it('requires the org ids before inserting live test events', () => {
    expect(validateTestEvents({ ...form, orgId: null, orgUnitRid: null })).toEqual({ orgId: 'Please enter org ID', orgUnitRid: 'Please enter org unit RID' });
    expect(validateTestEvents(form)).toEqual({});
  });

  it('leaves blank test-event fields out of the request', () => {
    expect(testEventsPayload(form)).toMatchObject({ orgId: 5, orgUnitRid: 7, phone: undefined, limit: undefined, eventTypes: undefined, randomDaysBack: 7, randomDaysForward: undefined });
    expect(testEventsPayload({ ...form, eventTypes: ['A'], limit: 3 })).toMatchObject({ eventTypes: ['A'], limit: 3 });
  });
});
