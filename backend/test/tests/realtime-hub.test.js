const { createRealtimeHub } = require('../../src/services/realtime-hub');

describe('realtime hub', () => {
  it('sends admin collection invalidations only to super admins in the same org', async () => {
    const hub = createRealtimeHub({ coalesceMs: 1 });
    const regular = [];
    const superAdmin = [];
    hub.openConnection({ orgId: 11, onEvent: (event) => regular.push(event) });
    hub.openConnection({ orgId: 11, superAdmin: true, onEvent: (event) => superAdmin.push(event) });
    hub.openConnection({ orgId: 12, superAdmin: true, onEvent: (event) => superAdmin.push(event) });
    hub.publish({ orgId: 11, view: 'admin', collection: 'users' });
    jest.advanceTimersByTime(1);
    expect(regular).toHaveLength(0);
    expect(superAdmin).toHaveLength(1);
    hub.closeAll();
  });

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('issues a short-lived single-use ticket bound to one user and organization', () => {
    const hub = createRealtimeHub({ ticketTtlMs: 1000 });
    const wrongUserTicket = hub.issueTicket({ userId: 'user-a', orgId: 11 });
    expect(hub.consumeTicket(wrongUserTicket, { userId: 'user-b', orgId: 11 })).toBeNull();

    const wrongOrgTicket = hub.issueTicket({ userId: 'user-a', orgId: 11 });
    expect(hub.consumeTicket(wrongOrgTicket, { userId: 'user-a', orgId: 12 })).toBeNull();

    const ticket = hub.issueTicket({ userId: 'user-a', orgId: 11 });
    expect(hub.consumeTicket(ticket, { userId: 'user-a', orgId: 11 })).toEqual({ userId: 'user-a', orgId: 11, superAdmin: false, sessionExpiresAt: null });
    expect(hub.consumeTicket(ticket, { userId: 'user-a', orgId: 11 })).toBeNull();
  });

  it('expires tickets and never reuses them', () => {
    const hub = createRealtimeHub({ ticketTtlMs: 1000 });
    const ticket = hub.issueTicket({ userId: 'user-a', orgId: 11 });
    jest.advanceTimersByTime(1001);

    expect(hub.consumeTicket(ticket, { userId: 'user-a', orgId: 11 })).toBeNull();
  });

  it('delivers only organization-matched events and replays after Last-Event-ID', () => {
    const hub = createRealtimeHub({ coalesceMs: 1000 });
    const delivered = [];
    const connection = hub.openConnection({ orgId: 11, onEvent: (event) => delivered.push(event) });

    hub.publish({ orgId: 12, view: 'logs' });
    hub.publish({ orgId: 11, view: 'logs' });
    jest.advanceTimersByTime(1000);
    const lastId = delivered[0].id;
    hub.publish({ orgId: 11, view: 'dashboard' });
    jest.advanceTimersByTime(1000);
    connection.close();

    const resumed = hub.openConnection({ orgId: 11, lastEventId: lastId, onEvent: () => {} });
    expect(delivered).toHaveLength(2);
    expect(resumed.replay.map((event) => event.view)).toEqual(['dashboard']);
    expect(resumed.replay.every((event) => event.orgId === 11)).toBe(true);
    resumed.close();
  });

  it('coalesces repeated invalidations for one organization and view within one second', () => {
    const hub = createRealtimeHub({ coalesceMs: 1000 });
    const events = [];
    hub.openConnection({ orgId: 11, onEvent: (event) => events.push(event) });

    hub.publish({ orgId: 11, view: 'dashboard' });
    hub.publish({ orgId: 11, view: 'dashboard' });
    hub.publish({ orgId: 11, view: 'logs' });
    jest.advanceTimersByTime(1000);

    expect(events.map((event) => event.view).sort()).toEqual(['dashboard', 'logs']);
  });

  it('sends a full invalidation when the global replay buffer evicted another orgs recent event', () => {
    const hub = createRealtimeHub({ coalesceMs: 1, replayLimit: 1 });
    hub.publish({ orgId: 11, view: 'logs' });
    jest.advanceTimersByTime(1);
    const lastEventId = '1';
    hub.publish({ orgId: 12, view: 'dashboard' });
    jest.advanceTimersByTime(1);
    hub.publish({ orgId: 12, view: 'dashboard' });
    jest.advanceTimersByTime(1);

    const resumed = hub.openConnection({ orgId: 11, lastEventId, onEvent: () => {} });
    expect(resumed.replay).toEqual([expect.objectContaining({ id: '3', orgId: 11, view: 'all' })]);
    resumed.close();
  });

  it('enforces global and per-organization connection caps', () => {
    const hub = createRealtimeHub({ maxConnections: 2, maxConnectionsPerOrg: 1 });
    const first = hub.openConnection({ orgId: 11, onEvent: () => {} });
    expect(() => hub.openConnection({ orgId: 11, onEvent: () => {} })).toThrow('connection limit');
    const second = hub.openConnection({ orgId: 12, onEvent: () => {} });
    expect(() => hub.openConnection({ orgId: 13, onEvent: () => {} })).toThrow('connection limit');
    first.close();
    second.close();
  });
});
