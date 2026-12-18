'use strict';

/**
 * Record a request that does a batch of work (bulk operations, imports) as a background operation
 * (issue #39). The record is `running` from the moment the request starts and gets its real outcome when the
 * response is sent: `completed`, `partially_completed` (some items failed), `failed`, or `not_started` (the
 * request was rejected before any work). A request is never reported as a completed job until it has ended.
 */

const operations = require('../data/operations');

/** What a bulk or import response says about its items: { total, failed, done } or null. */
function summaryOf(body) {
  const summary = body && (body.summary || (body.results && body.results.summary) || (body.result && body.result.summary));
  if (!summary || typeof summary !== 'object') return null;
  const total = Number(summary.total);
  const failed = Number(summary.failed) || 0;
  const successful = summary.successful !== undefined ? Number(summary.successful) : summary.created !== undefined ? Number(summary.created) : null;
  return {
    total: Number.isFinite(total) ? total : null,
    failed,
    done: Number.isFinite(successful) ? successful : Number.isFinite(total) ? total - failed : null,
  };
}

function outcomeOf(statusCode, body) {
  const summary = summaryOf(body);
  if (statusCode >= 400 && statusCode < 500) return { state: 'not_started', message: String((body && body.error) || 'The request was rejected').slice(0, 200), summary };
  if (statusCode >= 500) {
    const partial = summary && summary.done > 0;
    return { state: partial ? 'partially_completed' : 'failed', message: String((body && body.error) || 'It failed').slice(0, 200), summary };
  }
  if (summary && summary.failed > 0) return { state: summary.done > 0 ? 'partially_completed' : 'failed', message: `${summary.failed} failed`, summary };
  return { state: 'completed', message: null, summary };
}

/**
 * `kind`: an operation kind. `label(req)`: what to call it (no payload, no names of people).
 * `applies(req)`: false to skip (for example read-only paths).
 */
function trackOperation({ kind, label, applies = () => true }) {
  return (req, res, next) => {
    if (!applies(req) || !req.user || !req.orgId) return next();
    const orgId = req.orgId;
    const started = operations.start({ orgId, kind, scope: { label: label(req) }, requestedBy: req.user.id, state: 'running' });
    let body;
    const json = res.json.bind(res);
    res.json = (payload) => { body = payload; return json(payload); };
    res.once('finish', () => {
      started
        .then((op) => {
          const { state, message, summary } = outcomeOf(res.statusCode, body);
          return operations.finish(op.id, orgId, state, { message, ...(summary ? { done: summary.done, total: summary.total } : {}) });
        })
        .catch(() => {});
    });
    res.once('close', () => {
      // The client went away before an answer: we do not know how it ended unless 'finish' already fired.
      if (res.writableFinished) return;
      started.then((op) => operations.finish(op.id, orgId, 'outcome_unknown', { message: 'The connection closed before an answer was sent.' })).catch(() => {});
    });
    return next();
  };
}

module.exports = { trackOperation, summaryOf, outcomeOf };
