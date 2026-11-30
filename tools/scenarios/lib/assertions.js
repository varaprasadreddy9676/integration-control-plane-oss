'use strict';

const crypto = require('node:crypto');

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
}

function canonicalJson(value) { return JSON.stringify(canonicalize(value)); }

function canonicalHash(value) { return crypto.createHash('sha256').update(canonicalJson(value)).digest('hex'); }

function equalJson(actual, expected) { return canonicalJson(actual) === canonicalJson(expected); }

function traceShape(response) {
  if (!response || response.success !== true || !response.data || typeof response.data !== 'object') return null;
  return response.data;
}

function collectObjects(value, predicate, found = []) {
  if (!value || typeof value !== 'object') return found;
  if (predicate(value)) found.push(value);
  for (const child of Object.values(value)) collectObjects(child, predicate, found);
  return found;
}

function assertTrace(response, expected = {}) {
  const trace = traceShape(response);
  const errors = [];
  if (!trace) return { ok: false, trace: null, errors: ['trace response must contain success=true and data'] };
  const strings = JSON.stringify(trace);
  if (!trace.delivery || !Array.isArray(trace.attempts) || trace.attempts.length < 1) errors.push('trace must contain delivery and at least one attempt');
  else if (!trace.attempts.some((attempt) => Array.isArray(attempt.steps) && attempt.steps.length > 0)) errors.push('trace attempts must contain at least one step');
  for (const [field, value] of Object.entries(expected.fields || {})) {
    const actual = field.split('.').reduce((current, key) => current == null ? undefined : current[key], trace);
    if (actual !== value) errors.push(`trace.${field}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actual)}`);
  }
  if (expected.mustContain && !expected.mustContain.every((value) => strings.includes(String(value)))) errors.push('trace is missing required stage evidence');
  if (expected.mustNotContain && expected.mustNotContain.some((value) => strings.includes(String(value)))) errors.push('trace contains a forbidden secret');
  if (expected.stageOutcomes) {
    const stages = collectObjects(trace, (item) => item.stepId || item.stageId || item.stageName || item.stepName || item.stage || item.hook);
    for (const outcome of expected.stageOutcomes) {
      const summaryMatch = Object.entries(trace.stageSummary || {}).some(([stageId, stage]) =>
        (stageId === outcome.id || stage.stageId === outcome.id || stage.name === outcome.name) &&
        (!outcome.outcome || String(stage.outcome || stage.status).toLowerCase() === outcome.outcome.toLowerCase())
      );
      const matched = summaryMatch || stages.some((stage) => {
        const nested = stage.stage && typeof stage.stage === 'object' ? stage.stage : {};
        const idMatches = outcome.id && [stage.stepId, stage.stageId, nested.id, nested.stageId].some((id) => id === outcome.id);
        const nameMatches = outcome.name && [stage.name, stage.stageName, stage.stepName, nested.name].some((name) => name === outcome.name);
        const outcomeMatches = !outcome.outcome || String(stage.outcome || stage.status || stage.result?.outcome || stage.result?.status).toLowerCase() === outcome.outcome.toLowerCase();
        return Boolean(idMatches || nameMatches) && outcomeMatches;
      });
      if (!matched) errors.push(`trace has no matching stage outcome for ${outcome.id || outcome.name}`);
    }
  }
  return { ok: errors.length === 0, trace, errors };
}

module.exports = { canonicalize, canonicalJson, canonicalHash, equalJson, traceShape, assertTrace, collectObjects };
