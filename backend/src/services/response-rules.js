'use strict';

/**
 * Per-integration (or per-action) response rules: how to judge a destination's
 * answer when the HTTP status alone is not the truth. Optional; with no rules
 * the default classification applies (2xx ok, 5xx/429/401/403 retry, other 4xx
 * permanent).
 *
 *   responseRules: [
 *     { status: [200], bodyPath: 'status', equals: 'failed', outcome: 'PERMANENT', reason: 'Provider rejected the message' },
 *     { status: ['4xx'], bodyPath: 'error.code', in: ['RATE_LIMIT', 'BUSY'], outcome: 'RETRY' },
 *     { status: [409], outcome: 'SUCCESS', reason: 'Already exists at the destination' },
 *   ]
 *
 * Match fields (all given ones must match): status (numbers or '2xx'..'5xx'),
 * bodyPath with equals | notEquals | in | contains | exists, bodyContains (raw text).
 * outcome: SUCCESS | RETRY | PERMANENT. The first matching rule wins.
 */

const OUTCOMES = new Set(['SUCCESS', 'RETRY', 'PERMANENT']);

function statusMatches(patterns, status) {
  if (!Array.isArray(patterns) || patterns.length === 0) return true;
  return patterns.some((pattern) => {
    if (typeof pattern === 'number') return pattern === status;
    const text = String(pattern).trim().toLowerCase();
    if (/^[1-5]xx$/.test(text)) return Math.floor(status / 100) === Number(text[0]);
    return Number(text) === status;
  });
}

function getPath(value, path) {
  return String(path).split('.').reduce((current, key) => {
    if (current == null) return undefined;
    if (Array.isArray(current) && /^\d+$/.test(key)) return current[Number(key)];
    return current[key];
  }, value);
}

function bodyMatches(rule, bodyText, bodyJson) {
  if (rule.bodyContains != null && !String(bodyText || '').includes(String(rule.bodyContains))) return false;
  if (!rule.bodyPath) return true;
  const actual = bodyJson === undefined ? undefined : getPath(bodyJson, rule.bodyPath);
  if (rule.exists !== undefined) return rule.exists ? actual !== undefined : actual === undefined;
  if (rule.equals !== undefined) return actual !== undefined && String(actual) === String(rule.equals);
  if (rule.notEquals !== undefined) return actual !== undefined && String(actual) !== String(rule.notEquals);
  if (Array.isArray(rule.in)) return actual !== undefined && rule.in.map(String).includes(String(actual));
  if (rule.contains !== undefined) return actual !== undefined && String(actual).includes(String(rule.contains));
  return actual !== undefined;
}

/** Returns { outcome, reason, ruleIndex } for the first matching rule, or null. */
function evaluateResponseRules(rules, { status, bodyText }) {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  let bodyJson;
  try { bodyJson = bodyText ? JSON.parse(bodyText) : undefined; } catch (_error) { bodyJson = undefined; }
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (!rule || !OUTCOMES.has(String(rule.outcome).toUpperCase())) continue;
    if (!statusMatches(rule.status, status)) continue;
    if (!bodyMatches(rule, bodyText, bodyJson)) continue;
    const outcome = String(rule.outcome).toUpperCase();
    const fallback = outcome === 'SUCCESS' ? 'Accepted by response rule' : outcome === 'RETRY' ? 'Temporary failure (response rule)' : 'Rejected by the destination (response rule)';
    return { outcome, reason: rule.reason || fallback, ruleIndex: index };
  }
  return null;
}

/** Validation for saving an integration: returns a list of problems (empty when fine). */
function validateResponseRules(rules) {
  if (rules == null) return [];
  if (!Array.isArray(rules)) return ['responseRules must be a list'];
  const problems = [];
  rules.forEach((rule, index) => {
    if (!rule || typeof rule !== 'object') { problems.push(`responseRules[${index}] must be an object`); return; }
    if (!OUTCOMES.has(String(rule.outcome).toUpperCase())) problems.push(`responseRules[${index}].outcome must be SUCCESS, RETRY or PERMANENT`);
    if (rule.status !== undefined && !Array.isArray(rule.status)) problems.push(`responseRules[${index}].status must be a list`);
  });
  return problems;
}

module.exports = { evaluateResponseRules, validateResponseRules };
