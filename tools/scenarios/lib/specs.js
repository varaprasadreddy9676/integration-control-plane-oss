'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REQUIRED = ['id', 'family', 'config', 'steps', 'expect'];

function validateSpec(spec, file = '<spec>') {
  const errors = [];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return [`${file}: expected an object`];
  for (const key of REQUIRED) if (!(key in spec)) errors.push(`${file}: missing ${key}`);
  if (typeof spec.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,80}$/.test(spec.id)) errors.push(`${file}: invalid id`);
  if (typeof spec.family !== 'string' || !spec.family.trim()) errors.push(`${file}: invalid family`);
  if (!spec.config || typeof spec.config !== 'object' || Array.isArray(spec.config)) errors.push(`${file}: config must be an object`);
  if (!Array.isArray(spec.steps) || !spec.steps.length || spec.steps.some((s) => !s || typeof s !== 'object' || typeof s.action !== 'string')) errors.push(`${file}: steps must be non-empty action objects`);
  if (!spec.expect || typeof spec.expect !== 'object' || Array.isArray(spec.expect)) errors.push(`${file}: expect must be an object`);
  else if (['OBSERVE', 'UNVERIFIABLE'].includes(spec.expect.deliveryStatus)) errors.push(`${file}: deliveryStatus must name an asserted outcome; OBSERVE and UNVERIFIABLE are not runnable expectations`);
  if (spec.steps?.[0]?.action === 'fire' && ['SUCCESS', 'FAILED'].includes(spec.expect?.deliveryStatus) && !Object.hasOwn(spec.expect, 'targetPayload')) errors.push(`${file}: fired event scenarios must declare the expected transformed targetPayload`);
  return errors;
}

function loadSpecs(dir = path.join(__dirname, '..', 'specs')) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const specs = [];
  const errors = [];
  for (const file of files) {
    try {
      const spec = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      errors.push(...validateSpec(spec, file));
      specs.push(spec);
    } catch (error) { errors.push(`${file}: ${error.message}`); }
  }
  const seen = new Set();
  for (const spec of specs) {
    if (seen.has(spec.id)) errors.push(`duplicate id: ${spec.id}`);
    seen.add(spec.id);
  }
  if (errors.length) throw new Error(`Invalid scenario catalogue:\n${errors.join('\n')}`);
  return specs;
}

module.exports = { REQUIRED, validateSpec, loadSpecs };
