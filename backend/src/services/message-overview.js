'use strict';

const { createHash } = require('crypto');
const { LEGACY_INTEGRATION_CONFIG_ID_FIELD, runLogsSearchWithFallback } = require('../data/logs');
const { previousWindow, assessPrevious, buildComparison } = require('../utils/period-comparison');

// Deliveries filters before grouping. A message sent to two destinations can
// appear in both outcome sets, but only once in each set and in the total.
const message = { $ifNull: ['$messageId', { $toString: '$_id' }] };
const failed = { $in: ['$status', ['FAILED', 'ABANDONED']] };
const totals = {
  total: { $sum: 1 },
  successful: { $sum: { $cond: ['$successful', 1, 0] } },
  failed: { $sum: { $cond: ['$failed', 1, 0] } },
  skipped: { $sum: { $cond: ['$skipped', 1, 0] } },
};

function messageStages(match) {
  return [
    { $match: match },
    {
      $group: {
        _id: message,
        failed: { $max: failed },
        successful: { $max: { $eq: ['$status', 'SUCCESS'] } },
        skipped: { $max: { $eq: ['$status', 'SKIPPED'] } },
      },
    },
    { $group: { _id: null, ...totals } },
  ];
}

function incidentVersion(orgId, row) {
  return createHash('sha256')
    .update(JSON.stringify([orgId, row.id, row.failed, row.lastFailure, row.lastFailureId, row.lastCategory]))
    .digest('hex');
}

function breakdown(key) {
  return [
    {
      $group: {
        _id: { key, message },
        failed: { $max: failed },
        scheduled: { $max: { $in: ['$triggerType', ['SCHEDULE', 'SCHEDULED']] } },
        latest: { $max: { $cond: [failed, { at: '$createdAt', id: '$_id', category: '$errorCategory' }, null] } },
      },
    },
    {
      $group: {
        _id: '$_id.key',
        total: totals.total,
        failed: totals.failed,
        scheduled: { $max: '$scheduled' },
        latest: { $max: '$latest' },
      },
    },
    { $sort: { _id: 1 } },
  ];
}

async function messageOverview(db, orgId, filters, timezone, hourly) {
  const start = new Date(filters.startDate);
  const end = new Date(filters.endDate);
  const window = previousWindow(start, end);
  const logs = db.collection('execution_logs');
  const aggregate = (stages) => logs.aggregate(stages, { allowDiskUse: true }).toArray();
  return runLogsSearchWithFallback(orgId, filters, 'messageOverview', async (match) => {
    const scope = { ...match };
    delete scope.createdAt;
    // Resolve the same current and historical references as the integration filter.
    const integration = {
      $toString: {
        $ifNull: [
          '$integrationRefKey',
          '$integrationConfigId',
          '$' + LEGACY_INTEGRATION_CONFIG_ID_FIELD,
          '$webhookConfigId',
          null,
        ],
      },
    };
    const bucket = { $dateToString: { date: '$createdAt', format: hourly ? '%H' : '%Y-%m-%d', timezone } };
    const [[current], [previous], earliest] = await Promise.all([
      aggregate([
        { $match: match },
        {
          $facet: {
            summary: messageStages(match).slice(1),
            contributors: breakdown(integration),
            timeline: breakdown(bucket),
          },
        },
      ]),
      aggregate(messageStages({ ...scope, createdAt: { $gte: window.start, $lte: window.end } })),
      logs.findOne(scope, { sort: { createdAt: 1 }, projection: { createdAt: 1 } }),
    ]);
    const summary = current.summary[0] || { total: 0, successful: 0, failed: 0, skipped: 0 };
    const comparison = buildComparison({
      current: summary,
      previous,
      window,
      assessment: assessPrevious({
        previousTotal: previous?.total,
        earliestAt: earliest?.createdAt,
        previousStart: window.start,
      }),
    });
    const contributors = current.contributors
      .filter((row) => row._id)
      .map((row) => {
        const item = {
          id: row._id,
          total: row.total,
          failed: row.failed,
          scheduled: row.scheduled,
          lastFailure: row.latest?.at,
        };
        return {
          ...item,
          version: incidentVersion(orgId, {
            ...item,
            lastFailureId: row.latest?.id,
            lastCategory: row.latest?.category,
          }),
        };
      });
    const ids = contributors.filter((item) => item.failed).map((item) => orgId + ':' + item.version);
    if (ids.length) {
      const seen = await db
        .collection('overview_acknowledgements')
        .find({ orgId, _id: { $in: ids } })
        .toArray();
      const byId = new Map(seen.map(({ _id, actor, at }) => [_id, { actor, at }]));
      for (const item of contributors) item.seen = byId.get(orgId + ':' + item.version);
    }
    return {
      summaryUnit: 'messages',
      summary,
      comparison,
      contributors,
      asOf: new Date(),
      timeline: current.timeline.map(({ _id, total, failed }) => ({ key: _id, total, failed })),
    };
  });
}

module.exports = { messageOverview, messageStages, incidentVersion };
