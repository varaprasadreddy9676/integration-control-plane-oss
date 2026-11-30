'use strict';

const { mapWithConcurrencyInOrder, scheduledIdempotencyKey } = require('../../src/processor/scheduler-worker');

describe('scheduled batch concurrency', () => {
  afterEach(() => jest.useRealTimers());

  it('starts rows in batch order, lets a fast row finish while a slow row runs, and respects the bound', async () => {
    jest.useFakeTimers();
    const started = [];
    const finished = [];
    let active = 0;
    let maxActive = 0;
    const work = mapWithConcurrencyInOrder(['slow', 'fast', 'next'], 2, async (row) => {
      started.push(row);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, row === 'slow' ? 100 : 10));
      active--;
      finished.push(row);
    });

    expect(started).toEqual(['slow', 'fast']);
    await jest.advanceTimersByTimeAsync(10);
    expect(finished).toEqual(['fast']);
    expect(started).toEqual(['slow', 'fast', 'next']);
    expect(maxActive).toBe(2);
    await jest.advanceTimersByTimeAsync(90);
    await work;
    expect(finished).toEqual(['fast', 'next', 'slow']);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('delivers a due reminder while a 61-action row holds its own ordered delay', async () => {
    jest.useFakeTimers();
    const delivered = [];
    const work = mapWithConcurrencyInOrder(['61-action-row', 'due-reminder'], 2, async (row) => {
      if (row === 'due-reminder') { delivered.push({ row, at: Date.now() }); return; }
      for (let action = 0; action < 61; action += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10000));
      }
      delivered.push({ row, at: Date.now() });
    });

    expect(delivered).toEqual([{ row: 'due-reminder', at: Date.now() }]);
    await jest.advanceTimersByTimeAsync(610000);
    await work;
    expect(delivered[1]).toMatchObject({ row: '61-action-row' });
    expect(delivered[1].at - delivered[0].at).toBe(610000);
  });

  it('uses a stable key per row, action and send generation, independent of retry count', () => {
    const scheduled = { id: 'row-1', sendGeneration: 3, attemptCount: 1 };
    const first = scheduledIdempotencyKey(scheduled, 2);
    expect(scheduledIdempotencyKey({ ...scheduled, attemptCount: 12 }, 2)).toBe(first);
    expect(scheduledIdempotencyKey(scheduled, 3)).not.toBe(first);
    expect(scheduledIdempotencyKey({ ...scheduled, sendGeneration: 4 }, 2)).not.toBe(first);
  });
});
