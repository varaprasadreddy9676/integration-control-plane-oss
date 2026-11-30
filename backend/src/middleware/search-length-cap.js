'use strict';

const MAX_SEARCH_LENGTH = 256;

function searchLengthCap(req, res, next) {
  if (!Object.prototype.hasOwnProperty.call(req.query || {}, 'search')) return next();
  const search = req.query.search;
  if (typeof search !== 'string') return res.status(400).json({ error: 'search must be a string no longer than 256 characters', code: 'SEARCH_TOO_LONG' });
  if (search.length > MAX_SEARCH_LENGTH) return res.status(400).json({ error: 'search must be no longer than 256 characters', code: 'SEARCH_TOO_LONG' });
  return next();
}

module.exports = searchLengthCap;
module.exports.MAX_SEARCH_LENGTH = MAX_SEARCH_LENGTH;
