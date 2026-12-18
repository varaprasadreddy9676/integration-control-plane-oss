'use strict';

const {
  generateActionId,
  isActionId,
  assignIdsOnCreate,
  reconcileActionIds,
} = require('../../src/utils/action-ids');

const idsOf = (actions) => actions.map((a) => a.id);

describe('destination ids: the id itself', () => {
  it('is act_ plus 12 url-safe characters and differs every time', () => {
    const seen = new Set();
    for (let i = 0; i < 500; i += 1) {
      const id = generateActionId();
      expect(id).toMatch(/^act_[A-Za-z0-9_-]{12}$/);
      expect(isActionId(id)).toBe(true);
      seen.add(id);
    }
    expect(seen.size).toBe(500);
  });

  it('rejects things that are not ids', () => {
    for (const bad of [null, undefined, '', 'act_short', 'x_abcdefghijkl', 5, {}]) expect(isActionId(bad)).toBe(false);
  });
});

describe('destination ids: create', () => {
  it('gives every destination of a new integration an id', () => {
    const doc = assignIdsOnCreate({ actions: [{ name: 'A' }, { name: 'B' }] });
    expect(doc.actions.every((a) => isActionId(a.id))).toBe(true);
    expect(new Set(idsOf(doc.actions)).size).toBe(2);
    expect(doc.primaryActionId).toBeUndefined();
  });

  it('gives a single-destination integration an implicit primaryActionId', () => {
    const doc = assignIdsOnCreate({ targetUrl: 'https://partner.example.test/hook', actions: null });
    expect(isActionId(doc.primaryActionId)).toBe(true);
  });

  it('also gives one to an empty actions array', () => {
    expect(isActionId(assignIdsOnCreate({ targetUrl: 'https://partner.example.test', actions: [] }).primaryActionId)).toBe(true);
  });

  it('never copies ids that arrive with the payload (a duplicate gets fresh ids)', () => {
    const original = assignIdsOnCreate({ actions: [{ name: 'A' }, { name: 'B' }], primaryActionId: 'act_aaaaaaaaaaaa' });
    const copy = assignIdsOnCreate({ ...original, actions: original.actions.map((a) => ({ ...a })) });
    for (const [i, action] of copy.actions.entries()) expect(action.id).not.toBe(original.actions[i].id);
    const single = assignIdsOnCreate({ targetUrl: 'https://x.example.test', primaryActionId: 'act_bbbbbbbbbbbb' });
    expect(single.primaryActionId).not.toBe('act_bbbbbbbbbbbb');
  });

  it('does not change the object it was given', () => {
    const input = { actions: [{ name: 'A' }] };
    assignIdsOnCreate(input);
    expect(input.actions[0].id).toBeUndefined();
  });
});

describe('destination ids: update', () => {
  const existing = assignIdsOnCreate({ actions: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] });
  const [a, b, c] = existing.actions;

  it('keeps ids when destinations are reordered', () => {
    const next = reconcileActionIds([{ ...c }, { ...a }, { ...b }], existing.actions);
    expect(idsOf(next)).toEqual([c.id, a.id, b.id]);
  });

  it('keeps an id when a destination is renamed or edited', () => {
    const next = reconcileActionIds([{ ...a, name: 'A renamed', targetUrl: 'https://new.example.test' }, { ...b }, { ...c }], existing.actions);
    expect(idsOf(next)).toEqual([a.id, b.id, c.id]);
    expect(next[0].name).toBe('A renamed');
  });

  it('gives a new id only to a destination added', () => {
    const next = reconcileActionIds([{ ...a }, { ...b }, { ...c }, { name: 'D' }], existing.actions);
    expect(idsOf(next).slice(0, 3)).toEqual([a.id, b.id, c.id]);
    expect(isActionId(next[3].id)).toBe(true);
    expect([a.id, b.id, c.id]).not.toContain(next[3].id);
  });

  it('drops the id of a deleted destination and never reuses it', () => {
    const next = reconcileActionIds([{ ...a }, { ...c }], existing.actions);
    expect(idsOf(next)).toEqual([a.id, c.id]);
    const readded = reconcileActionIds([...next, { name: 'B' }], existing.actions.filter((x) => x.id !== b.id).concat([]));
    expect(readded[2].id).not.toBe(b.id);
  });

  it('does not trust an id that is not one of this integration\'s own', () => {
    const next = reconcileActionIds([{ ...a, id: 'act_zzzzzzzzzzzz' }], existing.actions);
    expect(next[0].id).not.toBe('act_zzzzzzzzzzzz');
    expect(isActionId(next[0].id)).toBe(true);
  });

  it('gives a second destination that repeats an id a fresh one', () => {
    const next = reconcileActionIds([{ ...a }, { ...a, name: 'copy of A' }], existing.actions);
    expect(next[0].id).toBe(a.id);
    expect(next[1].id).not.toBe(a.id);
    expect(isActionId(next[1].id)).toBe(true);
  });

  it('gives ids to destinations on an integration saved before ids existed', () => {
    const next = reconcileActionIds([{ name: 'Old A' }, { name: 'Old B' }], [{ name: 'Old A' }, { name: 'Old B' }]);
    expect(next.every((x) => isActionId(x.id))).toBe(true);
  });
});
