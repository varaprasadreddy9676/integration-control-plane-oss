'use strict';

/**
 * POST a body over http or https and collect the whole reply. The one place that
 * does this for the notification service, the failure report and the
 * communication adapters (Meta, MSG91, FCM); each of them interprets the reply
 * (status, JSON, its own error wording) itself.
 *
 *   httpPost({ url, headers, body, timeoutMs })
 *   httpPost({ hostname, path, headers, body, timeoutMs })      (https)
 *
 * `body` is a string (the Content-Length is set from it). Resolves to
 * { status, headers, body } for any status; rejects only on a network error or
 * (when timeoutMs is given) a timeout.
 */

const { URL } = require('url');
const { requestForOrg } = require('../services/destination-http-client');
const { assertSendingAllowed } = require('../services/sending-guard');

function target({ url, hostname, path }) {
  if (url) return new URL(url).href;
  return `https://${hostname}${path || '/'}`;
}

async function httpPost({ url, hostname, path, headers = {}, body = '', timeoutMs, orgId } = {}) {
  assertSendingAllowed('communication adapter HTTP request');
  const response = await requestForOrg({
    method: 'POST',
    url: target({ url, hostname, path }),
    headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
    body,
    timeoutMs,
  }, orgId);
  return { status: response.status || 0, headers: response.headers, body: response.body };
}

module.exports = { httpPost };
