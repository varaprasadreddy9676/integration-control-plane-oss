'use strict';

const { resolveDestination, REMOVED, CHANGED } = require('../../src/processor/resolve-destination');

const a = { id: 'act_aaaaaaaaaaaa', name: 'Partner A', targetUrl: 'https://a.partner.example.test/hook' };
const b = { id: 'act_bbbbbbbbbbbb', name: 'Partner B', targetUrl: 'https://b.partner.example.test/hook' };
const c = { id: 'act_cccccccccccc', name: 'Partner C', targetUrl: 'https://c.partner.example.test/hook' };
const integration = (actions, extra = {}) => ({ id: 'cfg-1', actions, ...extra });

describe('resolveDestination: record with an actionId', () => {
  it('finds the destination by id, wherever it is now', () => {
    const result = resolveDestination(integration([b, c, a]), { actionId: a.id, actionIndex: 0 });
    expect(result).toEqual({ ambiguous: false, action: a, index: 2, how: 'id' });
  });

  it('follows a rename and a changed URL', () => {
    const renamed = { ...a, name: 'Partner A (new name)', targetUrl: 'https://a2.partner.example.test/hook' };
    expect(resolveDestination(integration([b, renamed]), { actionId: a.id }).action).toBe(renamed);
  });

  it('is ambiguous when the destination was removed, even if another sits at its old position', () => {
    expect(resolveDestination(integration([b]), { actionId: a.id, actionIndex: 0 })).toEqual({ ambiguous: true, reason: REMOVED });
  });

  it('reads the id from metadata (dead letters)', () => {
    expect(resolveDestination(integration([b, a]), { metadata: { actionId: a.id, actionIndex: 0 } }).action).toBe(a);
  });

  it('resolves a single send by primaryActionId', () => {
    const single = integration([], { primaryActionId: 'act_pppppppppppp' });
    expect(resolveDestination(single, { actionId: 'act_pppppppppppp' })).toMatchObject({ ambiguous: false, action: null, how: 'id' });
    expect(resolveDestination(single, { actionId: 'act_zzzzzzzzzzzz' })).toEqual({ ambiguous: true, reason: REMOVED });
  });
});

describe('resolveDestination: older record without an actionId', () => {
  it('resolves when the integration has exactly one destination', () => {
    expect(resolveDestination(integration([a]), { actionIndex: 3 })).toMatchObject({ ambiguous: false, action: a, index: 0, how: 'single' });
  });

  it('is blocked when there are two destinations and nothing but a position', () => {
    expect(resolveDestination(integration([a, b]), { actionIndex: 0 })).toEqual({ ambiguous: true, reason: CHANGED });
  });

  it('resolves by name only when the name is unique and the URL is unchanged', () => {
    const record = { actionIndex: 1, actionName: 'Partner A', targetUrl: a.targetUrl };
    expect(resolveDestination(integration([b, a]), record)).toMatchObject({ ambiguous: false, action: a, index: 1, how: 'name-unique' });
  });

  it('is blocked when the name matches but the URL changed', () => {
    const record = { actionName: 'Partner A', targetUrl: 'https://old.partner.example.test/hook' };
    expect(resolveDestination(integration([b, a]), record).ambiguous).toBe(true);
  });

  it('is blocked when the name matches two destinations', () => {
    const twin = { ...a, id: 'act_dddddddddddd' };
    expect(resolveDestination(integration([a, twin]), { actionName: 'Partner A', targetUrl: a.targetUrl }).ambiguous).toBe(true);
  });

  it('is blocked when the record has no URL to check', () => {
    expect(resolveDestination(integration([a, b]), { actionName: 'Partner A' }).ambiguous).toBe(true);
  });

  it('a single-send record resolves to the integration itself', () => {
    expect(resolveDestination(integration(null), {})).toEqual({ ambiguous: false, action: null, index: null, how: 'single' });
  });

  it('a record of one destination of several is blocked if the integration no longer has destinations', () => {
    expect(resolveDestination(integration([]), { actionIndex: 1 }).ambiguous).toBe(true);
  });
});
