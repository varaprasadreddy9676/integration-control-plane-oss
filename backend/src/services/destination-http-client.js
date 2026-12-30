'use strict';

const mongodb = require('../mongodb');
const { request } = require('../stages/http/client');
const net = require('net');
const { Readable } = require('stream');
const config = require('../config');
const { assertSendingAllowed } = require('./sending-guard');

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

function normalizeAllowlist(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Error('internalNetworkAllowlist must be an array of at most 100 hosts');
  const hosts = value.map((host) => String(host).trim().toLowerCase());
  if (hosts.some((host) => !host || (!net.isIP(host) && !HOSTNAME.test(host)))) {
    throw new Error('internalNetworkAllowlist entries must be hostnames or IP addresses');
  }
  return [...new Set(hosts)];
}

async function getOrgDestinationPolicy(orgId) {
  if (config.security?.demoMode) return { allowHosts: [] };
  if (!Number.isInteger(Number(orgId)) || Number(orgId) <= 0) return { allowHosts: [] };
  const db = await mongodb.getDbSafe();
  const org = await db.collection('organizations').findOne(
    { orgId: Number(orgId) },
    { projection: { internalNetworkAllowlist: 1, _id: 0 } }
  );
  const globalAllowlist = normalizeAllowlist(require('../config').security?.internalNetworkAllowlist || []);
  return { allowHosts: [...new Set([...globalAllowlist, ...normalizeAllowlist(org && org.internalNetworkAllowlist)])] };
}

// Callers of this client have always been able to read large replies and to set their own time limit, so
// the small defaults meant for pipeline steps do not apply here.
const MAX_REPLY_BYTES = 25 * 1024 * 1024;
const SIGNAL_GOVERNS_MS = 20 * 60 * 1000;
const NO_LIMIT_GIVEN_MS = 5 * 60 * 1000;
const MAX_STREAM_BYTES = 100 * 1024 * 1024;
const DEFAULT_HEADERS = { accept: '*/*', 'user-agent': 'integration-gateway' };

function withDefaultHeaders(headers = {}) {
  const given = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  return { ...Object.fromEntries(Object.entries(DEFAULT_HEADERS).filter(([name]) => !given.has(name))), ...headers };
}

/** A call stopped by the caller's own timer is an AbortError, which is how timeouts are recognised. */
function asAbortError(error, signal) {
  if (signal?.aborted && error?.code === 'ABORTED') error.name = 'AbortError';
  return error;
}

async function requestForOrg(options, orgId) {
  assertSendingAllowed('HTTP request');
  const orgPolicy = await getOrgDestinationPolicy(orgId);
  const extraPolicy = options.policy || {};
  const policy = { ...orgPolicy, ...extraPolicy, allowHosts: [...new Set([...orgPolicy.allowHosts, ...normalizeAllowlist(extraPolicy.allowHosts)])] };
  try {
    return await request({
      ...options,
      headers: withDefaultHeaders(options.headers),
      timeoutMs: options.timeoutMs ?? (options.signal ? SIGNAL_GOVERNS_MS : NO_LIMIT_GIVEN_MS),
      maxResponseBytes: options.maxResponseBytes || MAX_REPLY_BYTES,
      policy,
    });
  } catch (error) {
    throw asAbortError(error, options.signal);
  }
}

function parseBody(body, headers, responseType) {
  if (responseType === 'arraybuffer') return Buffer.from(body, 'base64');
  const contentType = String(headers['content-type'] || '');
  // Plenty of servers label JSON as text, so the label does not decide.
  const text = typeof body === 'string' ? body.replace(/^\uFEFF/, '') : body;
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text || '')) {
    try { return JSON.parse(text); } catch (_error) { return body; }
  }
  return body;
}

/** Query parameters the way scripts have always had them: lists as key[], objects as key[name]. */
function appendParam(query, key, value) {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) value.forEach((item) => appendParam(query, `${key}[]`, item));
  else if (value instanceof Date) query.append(key, value.toISOString());
  else if (typeof value === 'object') Object.entries(value).forEach(([name, item]) => appendParam(query, `${key}[${name}]`, item));
  else query.append(key, String(value));
}

async function requestAxiosForOrg(options, orgId) {
  const headers = { ...(options.headers || {}) };
  let url = new URL(options.url);
  Object.entries(options.params || {}).forEach(([key, value]) => appendParam(url.searchParams, key, value));
  let body = options.data;
  const hasContentType = () => Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
  // Form posts, the way token endpoints usually want them.
  if (body instanceof URLSearchParams) body = body.toString();
  if (typeof body === 'string' && body && !hasContentType()) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (body !== undefined && body !== null && typeof body !== 'string' && !Buffer.isBuffer(body)) {
    body = JSON.stringify(body);
    if (!hasContentType()) headers['Content-Type'] = 'application/json';
  }
  const wantsBinary = options.responseType === 'arraybuffer' || options.responseType === 'stream';
  const demo = await require('../examples/demo-target').handleDemoRequest({ url: url.href, body, headers, method: options.method || 'GET' })
    || await require('./self-check-target').handleSelfCheckRequest({ url: url.href, headers, method: options.method || 'GET' });
  if (demo) {
    return {
      status: demo.status,
      data: parseBody(demo.body, demo.headers, options.responseType),
      headers: demo.headers,
    };
  }
  const response = await requestForOrg({
    method: options.method || 'GET', url: url.href, headers, body,
    timeoutMs: options.timeout ?? options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes || (options.responseType === 'stream' ? MAX_STREAM_BYTES : undefined),
    maxRedirects: options.maxRedirects ?? 21,
    responseType: wantsBinary ? 'base64' : 'text',
    resolve: options.resolve,
    signal: options.signal,
    policy: options.policy,
  }, orgId);
  if (response.bodyTruncated) throw Object.assign(new Error('HTTP response exceeded the configured size limit'), { code: 'RESPONSE_TOO_LARGE' });
  const data = options.responseType === 'stream'
    ? Readable.from([Buffer.from(response.body, 'base64')])
    : parseBody(response.body, response.headers, options.responseType);
  // Script helpers treat an error status as a failure, so a failed call cannot pass as done.
  if (options.throwOnErrorStatus && (response.status < 200 || response.status >= 300)) {
    throw Object.assign(new Error(`Request failed with status code ${response.status}`), {
      response: { status: response.status, data, headers: response.headers },
    });
  }
  return { status: response.status, data, headers: response.headers };
}

async function requestFetchForOrg(url, options = {}, orgId) {
  // This reserved host is never resolved or connected to. Demo requests are
  // dispatched to the exact in-process handler, which accepts only fixed paths.
  const demo = await require('../examples/demo-target').handleDemoRequest({
    url,
    body: options.body,
    headers: options.headers || {},
    method: options.method || 'GET',
  })
    || await require('./self-check-target').handleSelfCheckRequest({ url, headers: options.headers || {}, method: options.method || 'GET' });
  if (demo) {
    const headers = { get: (name) => demo.headers[String(name).toLowerCase()] || null };
    const text = async () => demo.body;
    return { ok: demo.status >= 200 && demo.status < 300, status: demo.status, headers, text, json: async () => JSON.parse(demo.body), arrayBuffer: async () => Buffer.from(demo.body), clone() { return { text }; } };
  }
  const response = await requestForOrg({
    method: options.method || 'GET', url, headers: options.headers || {}, body: options.body,
    timeoutMs: options.timeoutMs, maxResponseBytes: options.maxResponseBytes,
    signal: options.signal, resolve: options.resolve, policy: options.policy,
    ...(options.redirect === 'error' ? { maxRedirects: 0 } : {}),
  }, orgId);
  // The whole of what scripts and rules read from a reply's headers, not only get().
  const headers = {
    get: (name) => response.headers[String(name).toLowerCase()] || null,
    forEach: (visit) => Object.entries(response.headers).forEach(([name, value]) => visit(String(value), name)),
    entries: () => Object.entries(response.headers).map(([name, value]) => [name, String(value)])[Symbol.iterator](),
  };
  const text = async () => response.body;
  const result = {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    headers,
    text,
    json: async () => JSON.parse(response.body),
    arrayBuffer: async () => Buffer.from(response.body),
    clone() { return { text }; },
  };
  return result;
}

module.exports = { requestForOrg, requestAxiosForOrg, requestFetchForOrg, getOrgDestinationPolicy, normalizeAllowlist };
