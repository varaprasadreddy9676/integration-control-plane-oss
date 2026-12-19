'use strict';

/**
 * Who is making the request that is running. Background work (exports, held releases) is started deep inside
 * helpers that do not receive `req`; this lets them record who asked without threading it through every
 * caller. The request is read when asked, after authentication has set `req.user`.
 */

const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();

const rememberRequest = (req, _res, next) => storage.run({ req }, next);

function currentActor() {
  const req = storage.getStore()?.req;
  if (!req || !req.user || !req.user.id) return null;
  return { userId: String(req.user.id), orgId: req.orgId ? Number(req.orgId) : null };
}

module.exports = { rememberRequest, currentActor };
