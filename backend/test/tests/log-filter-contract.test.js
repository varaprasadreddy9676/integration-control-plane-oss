'use strict';

// Issue #20: one filter contract, and one answer per unit.

const {
  parseStatusSet, normaliseGrouping, appliedFilters, describeResponse, countUnits, unitCountStages, unitCountsFromRow,
} = require('../../src/utils/log-filter-contract');

describe('statuses are a set', () => {
  it.each([
    ['PENDING,RETRYING', ['PENDING', 'RETRYING']],
    [' pending , retrying ', ['PENDING', 'RETRYING']],
    [['FAILED', 'SKIPPED'], ['FAILED', 'SKIPPED']],
    ['PENDING_OR_RETRYING', ['PENDING', 'RETRYING']],
    ['SUCCESS,SUCCESS', ['SUCCESS']],
    ['', []],
    [undefined, []],
  ])('%j → %j', (input, expected) => {
    expect(parseStatusSet(input)).toEqual(expected);
  });
});

describe('grouping names the unit', () => {
  it('knows message, destination and attempt, and maps the old name', () => {
    expect(normaliseGrouping('message')).toBe('message');
    expect(normaliseGrouping('ATTEMPT')).toBe('attempt');
    expect(normaliseGrouping('log')).toBe('destination');
    expect(normaliseGrouping(undefined)).toBe('destination');
    expect(normaliseGrouping('nonsense')).toBe('destination');
  });

  it('every response says what it counted, which filters it applied and when', () => {
    const asOf = new Date('2026-12-18T10:00:00Z');
    const filters = { status: 'PENDING_OR_RETRYING', integrationConfigId: 'cfg-1', startDate: '2026-12-01', endDate: '2026-12-18', timezoneOffset: '-330' };
    expect(describeResponse({ filters, grouping: 'message', total: 12, asOf })).toEqual({
      appliedFilters: {
        statuses: ['PENDING', 'RETRYING'],
        integrationConfigId: 'cfg-1',
        time: { start: '2026-12-01', end: '2026-12-18', timezoneOffset: '-330' },
        grouping: 'message',
      },
      unit: 'messages',
      asOf: '2026-12-18T10:00:00.000Z',
      total: 12,
    });
    expect(describeResponse({ filters: {}, grouping: 'attempt', total: 0, asOf }).unit).toBe('attempts');
    expect(describeResponse({ filters: {}, grouping: 'destination', total: 0, asOf }).unit).toBe('destination_deliveries');
  });

  it('a total that was not counted is reported as unknown, not as 0', () => {
    const response = describeResponse({ filters: {}, grouping: 'destination', total: null });
    expect(response.totalUnknown).toBe(true);
    expect(response).not.toHaveProperty('total');
    expect(appliedFilters({}, 'message').grouping).toBe('message');
  });
});

// One source event sent to two destinations, one of which needed a retry: 1 message, 2 destination
// deliveries, 3 attempts. Every surface quotes these numbers.
const fanOut = [
  { _id: 'a', messageId: 'evt-1', integrationName: 'Partner A', attemptCount: 1, status: 'SUCCESS' },
  { _id: 'b', messageId: 'evt-1', integrationName: 'Partner B', attemptCount: 2, status: 'SUCCESS' },
];

describe('counts in each unit', () => {
  it('one event → two destinations → one retry is 1 message, 2 destination deliveries, 3 attempts', () => {
    expect(countUnits(fanOut)).toEqual({ messages: 1, destinationDeliveries: 2, attempts: 3 });
  });

  it('a log with no attempt count is one attempt, and rows without a message id are their own message', () => {
    expect(countUnits([{ _id: 'x' }, { _id: 'y', attemptCount: 0 }])).toEqual({ messages: 2, destinationDeliveries: 2, attempts: 2 });
  });

  // The pipeline the logs stats and the analytics overview both run, evaluated on the same rows.
  const evaluate = (stages, rows) => {
    const read = (expr, row) => {
      if (typeof expr === 'string' && expr.startsWith('$')) return row[expr.slice(1)];
      if (expr && expr.$ifNull) { const [a, b] = expr.$ifNull; const value = read(a, row); return value === undefined || value === null ? read(b, row) : value; }
      if (expr && expr.$toString) return String(read(expr.$toString, row));
      if (expr && expr.$max) return Math.max(...expr.$max.map((item) => read(item, row)));
      return expr;
    };
    let current = rows;
    for (const { $group } of stages) {
      const groups = new Map();
      for (const row of current) {
        const key = JSON.stringify(read($group._id, row));
        const acc = groups.get(key) || { _id: read($group._id, row) };
        for (const [field, spec] of Object.entries($group)) {
          if (field === '_id') continue;
          acc[field] = (acc[field] || 0) + Number(read(spec.$sum, row));
        }
        groups.set(key, acc);
      }
      current = [...groups.values()];
    }
    return current;
  };

  it('the aggregation both surfaces run gives the same three numbers', () => {
    expect(unitCountsFromRow(evaluate(unitCountStages(), fanOut)[0])).toEqual(countUnits(fanOut));
  });

  it('an empty result is zeros, not missing', () => {
    expect(unitCountsFromRow(undefined)).toEqual({ messages: 0, destinationDeliveries: 0, attempts: 0 });
  });
});
