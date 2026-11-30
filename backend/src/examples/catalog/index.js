'use strict';

const fs = require('fs');
const path = require('path');

const CATALOG_DIR = __dirname;
const examples = fs.readdirSync(CATALOG_DIR)
  .filter((name) => /^\d{2}-.*\.json$/.test(name))
  .sort()
  .map((name) => JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, name), 'utf8')));
const byId = new Map(examples.map((example) => [example.id, example]));

function validateCatalog(items = examples) {
  const errors = [];
  const ids = new Set();
  items.forEach((item, index) => {
    const prefix = `examples[${index}]`;
    for (const field of ['id', 'title', 'goal', 'audience', 'expectedOutcome']) {
      if (typeof item[field] !== 'string' || !item[field].trim()) errors.push(`${prefix}.${field} is required`);
    }
    if (ids.has(item.id)) errors.push(`${prefix}.id is duplicated`);
    ids.add(item.id);
    if (!Number.isInteger(item.order) || item.order !== index + 1) errors.push(`${prefix}.order must match catalog order`);
    if (typeof item.scenarioSpec !== 'string' || !item.scenarioSpec.trim()) errors.push(`${prefix}.scenarioSpec is required`);
    if (!Array.isArray(item.tags) || item.tags.length === 0) errors.push(`${prefix}.tags must be a non-empty list`);
    if (!item.sampleEvent || typeof item.sampleEvent.event_type !== 'string' || !item.sampleEvent.payload || typeof item.sampleEvent.payload !== 'object') {
      errors.push(`${prefix}.sampleEvent must have event_type and payload`);
    }
    if (!item.integration || typeof item.integration.endpoint !== 'string') errors.push(`${prefix}.integration.endpoint is required`);
    else if (!/^\/(echo|flaky|slow)(\?[^#]*)?$/.test(`/${item.integration.endpoint}`)) errors.push(`${prefix}.integration.endpoint is not a demo target route`);
    if (!Array.isArray(item.whatToLookAt) || item.whatToLookAt.length === 0) errors.push(`${prefix}.whatToLookAt must be a non-empty list`);
  });
  return { ok: errors.length === 0, errors };
}

function listExamples() {
  return examples.map(({ id, order, title, goal, audience, tags, sampleEvent, integration, expectedOutcome, whatToLookAt, scenarioSpec }) =>
    ({ id, order, title, goal, audience, tags, sampleEvent, integration, expectedOutcome, whatToLookAt, scenarioSpec }));
}

module.exports = { examples, byId, validateCatalog, listExamples };
