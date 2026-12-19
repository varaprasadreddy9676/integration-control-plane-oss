'use strict';

/**
 * GET /search?q= and POST /search { q } (issue #37). The term is taken out of the request before anything
 * else can log it, and POST lets a client keep it out of the URL altogether. Each kind of result is
 * permission-checked in the service; this route only needs a signed-in console user.
 */

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const { ForbiddenError, UnauthorizedError, ValidationError } = require('../utils/errors');
const { parsePositiveInt } = require('../utils/org-context');
const { logAudit } = require('../services/audit-logger');
const { runSearch } = require('../services/search');

const router = express.Router();

/** Remove the term from the query and the URL, so no later log line, error report or analytics hook sees it. */
function takeTerm(req) {
  const fromQuery = req.query ? req.query.q : undefined;
  const term = fromQuery !== undefined ? fromQuery : req.body && req.body.q;
  if (req.query) delete req.query.q;
  for (const key of ['originalUrl', 'url']) {
    if (typeof req[key] === 'string') req[key] = req[key].replace(/([?&])q=[^&]*(&|$)/, (_m, lead, tail) => (tail ? lead : '')).replace(/[?&]$/, '');
  }
  if (req.body && req.body.q !== undefined) req.body = { ...req.body, q: undefined };
  return term;
}

const handle = asyncHandler(async (req, res) => {
  const term = takeTerm(req);
  if (!req.user || !req.user.id) throw new UnauthorizedError('Authentication required');
  if (req.user.role === 'API_KEY' || req.user.isPortalSession) throw new ForbiddenError('Search is only available to console users');
  const orgId = parsePositiveInt(req.orgId || req.user.orgId);
  if (!orgId) throw new ValidationError('orgId is required');
  const found = await runSearch({
    orgId, user: req.user, rawTerm: term,
    audit: (entry) => logAudit({ ...entry, ipAddress: req.ip, userAgent: req.headers['user-agent'] }),
  });
  res.set('Cache-Control', 'no-store');
  res.json({ orgId, ...found });
});

router.get('/', handle);
router.post('/', handle);

module.exports = router;
