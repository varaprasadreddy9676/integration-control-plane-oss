'use strict';

const { checkUrl } = require('../stages/http/destination-policy');

/** Synchronous URL shape check. Network requests must use stages/http/client, which also resolves and pins DNS. */
function validateTargetUrl(targetUrl, { enforceHttps = false, allowedProtocols = ['http:', 'https:'], allowPrivate = false, allowHosts = [] } = {}) {
  if (!targetUrl) return { valid: false, reason: 'URL required' };
  const allowed = (allowHosts || []).map((entry) => String(entry).toLowerCase());
  const result = checkUrl(targetUrl, { allowPrivate, allowHosts: allowed });
  if (!result.ok) return { valid: false, reason: result.reason };
  if (!allowedProtocols.includes(result.url.protocol)) {
    return { valid: false, reason: 'Only HTTP and HTTPS URLs are allowed' };
  }
  if (enforceHttps && result.url.protocol !== 'https:') return { valid: false, reason: 'HTTPS required' };
  return { valid: true };
}

module.exports = { validateTargetUrl };
