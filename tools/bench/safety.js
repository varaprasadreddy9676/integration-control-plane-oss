'use strict';
function validateSafety(backendUrl, project) {
  let parsed;
  try { parsed = new URL(backendUrl); } catch { throw new Error('Backend URL must be a valid local URL'); }
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname.toLowerCase())) {
    throw new Error('Backend URL host must be localhost or 127.0.0.1');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Backend URL must not contain credentials, query parameters, or a fragment');
  }
  if (project !== 'icptest') throw new Error('Compose project must be icptest');
  return true;
}
module.exports = { validateSafety };
