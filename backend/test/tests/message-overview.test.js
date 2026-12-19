const { messageStages, incidentVersion } = require('../../src/services/message-overview');
const { buildLogsQuery } = require('../../src/data/logs');

test('message counts use Deliveries grouping after the same inclusive createdAt and scheduled filters', () => {
  const filters = {
    startDate: '2026-01-01T00:00:00.000Z',
    endDate: '2026-01-01T23:59:59.999Z',
    triggerType: 'SCHEDULED',
  };
  const match = buildLogsQuery(17, filters);
  expect(match.createdAt).toEqual({ $gte: new Date(filters.startDate), $lte: new Date(filters.endDate) });
  expect(match.triggerType).toEqual({ $in: ['SCHEDULE', 'SCHEDULED'] });
  const stages = messageStages(match);
  expect(stages[0]).toEqual({ $match: match });
  expect(stages[1].$group._id).toEqual({ $ifNull: ['$messageId', { $toString: '$_id' }] });
  expect(stages[1].$group.failed.$max.$in[1]).toEqual(buildLogsQuery(17, { status: 'FAILED' }).status.$in);
});

test('acknowledgement follows failure evidence and organization, independent of successful traffic', () => {
  const row = { id: 'letters', failed: 2, lastFailure: new Date(100), total: 3 };
  const version = incidentVersion(17, row);
  expect(incidentVersion(17, { ...row, total: 5 })).toBe(version);
  for (const change of [{ failed: 3 }, { lastFailure: new Date(200) }, { id: 'other' }])
    expect(incidentVersion(17, { ...row, ...change })).not.toBe(version);
  expect(incidentVersion(18, row)).not.toBe(version);
});

test('overview and the actual Deliveries page use the same scope, boundaries and message identity for fan-out', async () => {
  const mongodb = require('../../src/mongodb');
  const { getLogsPageGroupedByMessage } = require('../../src/data/logs');
  const { messageOverview } = require('../../src/services/message-overview');
  const filters = {
    startDate: '2026-01-01T00:00:00.000Z',
    endDate: '2026-01-01T23:59:59.999Z',
    direction: 'OUTBOUND',
    integrationConfigId: 'letters',
  };
  const pipelines = [];
  const collection = {
    findOne: async () => null,
    aggregate(stages) {
      pipelines.push(stages);
      return { toArray: async () => (stages[1].$facet ? [{ summary: [], contributors: [], timeline: [] }] : []) };
    },
  };
  const db = { collection: () => collection };
  jest.spyOn(mongodb, 'isConnected').mockReturnValue(true);
  jest.spyOn(mongodb, 'getDbSafe').mockResolvedValue(db);
  try {
    const overview = await messageOverview(db, 17, filters, 'UTC', true);
    const page = await getLogsPageGroupedByMessage(17, filters);
    const [current, , list] = pipelines;
    expect(overview.summaryUnit).toBe(page.unit);
    expect(current[0]).toEqual(list[0]);
    const identity = list.find((stage) => stage.$group).$group._id;
    const { summary, contributors, timeline } = current[1].$facet;
    expect(summary[0].$group._id).toEqual(identity);
    expect(contributors[0].$group._id.message).toEqual(identity);
    expect(timeline[0].$group._id.message).toEqual(identity);
    expect(timeline[0].$group._id.key.$dateToString.date).toBe('$createdAt');
    expect(summary[0].$group.successful.$max.$eq).toEqual(['$status', 'SUCCESS']);
    expect(summary[0].$group.skipped.$max.$eq).toEqual(['$status', 'SKIPPED']);
  } finally {
    jest.restoreAllMocks();
  }
});

test('acknowledge records the authenticated viewer and time and leaves the failed group visible on reload', async () => {
  const mongodb = require('../../src/mongodb');
  const { messageOverview } = require('../../src/services/message-overview');
  const router = require('../../src/routes/analytics');
  const handler = router.stack.find((layer) => layer.route?.path === '/overview/acknowledge').route.stack[0].handle;
  const at = new Date('2026-01-01T10:30:00Z');
  const current = {
    summary: [{ total: 1, successful: 1, failed: 1, skipped: 0 }],
    contributors: [{ _id: 'letters', total: 1, failed: 1, latest: { at, id: 'first' } }],
    timeline: [{ _id: '10', total: 1, failed: 1 }],
  };
  const logs = {
    aggregate: (stages) => ({ toArray: async () => (stages[1].$facet ? [current] : []) }),
    findOne: async () => null,
  };
  const receipts = new Map();
  const acknowledgements = {
    updateOne: async (query, update) => receipts.set(query._id, { ...query, ...update.$set }),
    find: (query) => ({ toArray: async () => query._id.$in.map((id) => receipts.get(id)).filter(Boolean) }),
  };
  const db = { collection: (name) => (name === 'execution_logs' ? logs : acknowledgements) };
  jest.spyOn(mongodb, 'getDbSafe').mockResolvedValue(db);
  try {
    const read = () =>
      messageOverview(
        db,
        17,
        {
          startDate: '2026-01-01T00:00:00Z',
          endDate: '2026-01-01T23:59:59.999Z',
        },
        'UTC',
        true
      );
    const { version } = (await read()).contributors[0];
    const receipt = await new Promise((resolve, reject) =>
      handler(
        { orgId: 17, user: { id: 'reviewer' }, body: { version, actor: 'someone else' } },
        { json: resolve, sendStatus: reject },
        reject
      )
    );
    expect(receipt).toEqual({ actor: 'reviewer', at: expect.any(Date) });
    expect((await read()).contributors[0]).toMatchObject({ seen: receipt, failed: 1 });
    current.contributors[0].latest.id = 'second';
    expect((await read()).contributors[0].seen).toBeUndefined();
  } finally {
    jest.restoreAllMocks();
  }
});
