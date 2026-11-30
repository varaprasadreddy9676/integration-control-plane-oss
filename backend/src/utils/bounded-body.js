'use strict';

const crypto = require('crypto');
const { redactSecrets } = require('./secret-redaction');

const DEFAULT_FIELD_LIMIT = 256 * 1024;
const DEFAULT_DOCUMENT_BUDGET = 1024 * 1024;
const DEFAULT_DOCUMENT_LIMIT = 12 * 1024 * 1024;
const BODY_FIELD = /(?:body|payload|result)$/i;
const REQUIRED_FIELDS = new Set(['_id', 'id', 'orgId', 'traceId', 'direction', 'triggerType', 'status', 'createdAt', 'updatedAt']);

function limitFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function utf8Slice(buffer, start, end) {
  let from = Math.max(0, start);
  let to = Math.min(buffer.length, end);
  while (from < to && (buffer[from] & 0xc0) === 0x80) from += 1;
  while (to > from && to < buffer.length && (buffer[to] & 0xc0) === 0x80) to -= 1;
  return buffer.subarray(from, to).toString('utf8');
}

function markerFor(value, maxBytes, remainingBytes) {
  let source;
  let json = typeof value !== 'string';
  try {
    source = json ? JSON.stringify(value) : value;
  } catch (_error) {
    source = String(value);
    json = false;
  }
  if (source === undefined) source = 'undefined';
  if (!json && typeof source === 'string' && /^[\s]*[\[{]/.test(source)) {
    try { JSON.parse(source); json = true; } catch (_error) { /* text is not necessarily JSON */ }
  }
  const bytes = Buffer.from(source, 'utf8');
  const keep = Math.max(0, Math.min(maxBytes, remainingBytes));
  const headBytes = Math.ceil(keep / 2);
  const tailBytes = Math.floor(keep / 2);
  return {
    truncated: true,
    originalBytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    ...(json ? { contentType: 'application/json' } : {}),
    head: utf8Slice(bytes, 0, headBytes),
    tail: utf8Slice(bytes, bytes.length - tailBytes, bytes.length),
  };
}

function bsonSize(doc) {
  try {
    return require('bson').calculateObjectSize(doc);
  } catch (_error) {
    return Buffer.byteLength(JSON.stringify(doc));
  }
}

function boundStoredDocument(input, options = {}) {
  const fieldLimit = options.fieldLimit || limitFromEnv('LOG_BODY_FIELD_LIMIT_BYTES', DEFAULT_FIELD_LIMIT);
  const budget = options.documentBudget || limitFromEnv('LOG_BODY_DOCUMENT_BUDGET_BYTES', DEFAULT_DOCUMENT_BUDGET);
  const safetyLimit = options.documentLimit || limitFromEnv('LOG_DOCUMENT_SAFETY_LIMIT_BYTES', DEFAULT_DOCUMENT_LIMIT);
  let remaining = budget;
  const doc = clone(redactSecrets(input, options));

  function walk(value, parentKey) {
    if (value === null || value === undefined) return value;
    if (BODY_FIELD.test(parentKey)) {
      const size = Buffer.byteLength(typeof value === 'string' ? value : safeJson(value));
      if (size > fieldLimit || size > remaining) {
        const marker = markerFor(value, fieldLimit, remaining);
        remaining = Math.max(0, remaining - Buffer.byteLength(safeJson(marker)));
        return marker;
      }
      remaining -= size;
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => walk(item, parentKey));
    if (isPlainObject(value)) {
      const result = {};
      Object.keys(value).forEach((key) => { result[key] = walk(value[key], key); });
      return result;
    }
    return value;
  }

  let bounded = walk(doc, '');
  let dropped = [];
  while (bsonSize(bounded) > safetyLimit) {
    const candidates = Object.keys(bounded).filter((key) => !REQUIRED_FIELDS.has(key) && !['logTruncation'].includes(key) && !dropped.includes(key))
      .map((key) => ({ key, size: bsonSize(bounded[key]) }))
      .sort((a, b) => b.size - a.size);
    if (!candidates.length) break;
    const field = candidates[0].key;
    delete bounded[field];
    dropped.push(field);
  }
  if (dropped.length) {
    bounded.logTruncation = { ...(bounded.logTruncation || {}), optionalFieldsDropped: dropped };
  }
  return bounded;
}

function safeJson(value) {
  try { return JSON.stringify(value); } catch (_error) { return String(value); }
}

// Only plain JSON-like objects are rebuilt. BSON values (ObjectId, Decimal128, Long,
// Binary, Timestamp), RegExp and other class instances must pass through untouched,
// or they would be copied into empty objects and corrupt the stored document.
function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(clone);
  if (!isPlainObject(value)) return value;
  const copy = {};
  Object.keys(value).forEach((key) => { copy[key] = clone(value[key]); });
  return copy;
}

module.exports = { boundStoredDocument, markerFor, DEFAULT_FIELD_LIMIT, DEFAULT_DOCUMENT_BUDGET, DEFAULT_DOCUMENT_LIMIT };
