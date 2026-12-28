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

async function requestForOrg(options, orgId) {
  assertSendingAllowed('HTTP request');
  const orgPolicy = await getOrgDestinationPolicy(orgId);
  const extraPolicy = options.policy || {};
  return request({ ...options, policy: { ...orgPolicy, ...extraPolicy, allowHosts: [...new Set([...orgPolicy.allowHosts, ...normalizeAllowlist(extraPolicy.allowHosts)])] } });
}

function parseBody(body, headers, responseType) {
  if (responseType === 'arraybuffer') return Buffer.from(body, 'base64');
  const contentType = String(headers['content-type'] || '');
  if (/json/i.test(contentType)) {
    try { return JSON.parse(body); } catch (_error) { return body; }
  }
  return body;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;

async function requestAxiosForOrg(options, orgId) {
  const headers = { ...(options.headers || {}) };
  let url = new URL(options.url);
  Object.entries(options.params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  });
  let body = options.data;
  if (body !== undefined && body !== null && typeof body !== 'string' && !Buffer.isBuffer(body)) {
    body = JSON.stringify(body);
    if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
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
    // Files (documents, images) are far larger than API replies, whichever way the script asks for them.
    maxResponseBytes: options.maxResponseBytes || (wantsBinary ? MAX_FILE_BYTES : undefined),
    maxRedirects: options.maxRedirects,
    responseType: wantsBinary ? 'base64' : 'text',
    resolve: options.resolve,
    policy: options.policy,
  }, orgId);
  if (response.bodyTruncated) throw Object.assign(new Error('HTTP response exceeded the configured size limit'), { code: 'RESPONSE_TOO_LARGE' });
  const data = options.responseType === 'stream'
    ? Readable.from([Buffer.from(response.body, 'base64')])
    : parseBody(response.body, response.headers, options.responseType);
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
  }, orgId);
  const headers = { get: (name) => response.headers[String(name).toLowerCase()] || null };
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
