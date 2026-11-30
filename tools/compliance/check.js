#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { parseFrontMatter } = require('./lib/yaml');
const { loadControls, validateControlsDoc, summarizeStatuses } = require('./lib/controls');

const REQUIRED_POLICY_FIELDS = ['id', 'title', 'owner', 'review_cycle', 'last_reviewed', 'next_review', 'version', 'controls'];
const REQUIRED_POLICY_SECTIONS = ['Purpose', 'Scope', 'Owner', 'Rules', 'Review Cycle', 'Version History'];

function walkFiles(dir, extFilter) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = walkFiles(full, extFilter);
      for (let j = 0; j < nested.length; j++) results.push(nested[j]);
    } else if (!extFilter || full.endsWith(extFilter)) {
      results.push(full);
    }
  }
  return results.sort();
}

function validatePolicies(rootDir, controlIds) {
  const errors = [];
  const policiesDir = path.join(rootDir, 'docs', 'compliance', 'policies');
  if (!fs.existsSync(policiesDir)) {
    return ['Missing docs/compliance/policies/ directory'];
  }
  const files = walkFiles(policiesDir, '.md');
  if (files.length === 0) {
    return ['No policy files found under docs/compliance/policies/'];
  }

  const seenPolicyIds = {};
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const rel = path.relative(rootDir, file);
    const content = fs.readFileSync(file, 'utf8');
    let parsed;
    try {
      parsed = parseFrontMatter(content);
    } catch (err) {
      errors.push(rel + ': failed to parse YAML front matter (' + err.message + ')');
      continue;
    }

    const fm = parsed.frontMatter;
    if (!fm || typeof fm !== 'object') {
      errors.push(rel + ': missing YAML front matter');
      continue;
    }

    for (let f = 0; f < REQUIRED_POLICY_FIELDS.length; f++) {
      const key = REQUIRED_POLICY_FIELDS[f];
      if (fm[key] === undefined || fm[key] === null || fm[key] === '') {
        errors.push(rel + ': front matter missing required field "' + key + '"');
      }
    }

    if (fm.id) {
      if (seenPolicyIds[fm.id]) {
        errors.push(rel + ': duplicate policy id "' + fm.id + '" (also in ' + seenPolicyIds[fm.id] + ')');
      }
      seenPolicyIds[fm.id] = rel;
    }

    if (!Array.isArray(fm.controls) || fm.controls.length === 0) {
      errors.push(rel + ': front matter "controls" must be a non-empty array');
    } else {
      for (let c = 0; c < fm.controls.length; c++) {
        const cid = fm.controls[c];
        if (!controlIds[cid]) {
          errors.push(rel + ': references unknown control id "' + cid + '"');
        }
      }
    }

    for (let s = 0; s < REQUIRED_POLICY_SECTIONS.length; s++) {
      const sec = REQUIRED_POLICY_SECTIONS[s];
      const headingRegex = new RegExp('^#{1,4}\\s+' + sec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'im');
      if (!headingRegex.test(parsed.body)) {
        errors.push(rel + ': missing required section heading "' + sec + '"');
      }
    }
  }
  return errors;
}

function checkProhibitedClaims(rootDir) {
  const errors = [];
  const complianceDir = path.join(rootDir, 'docs', 'compliance');
  const files = walkFiles(complianceDir);
  const restrictedClaimRe = new RegExp('\\b' + ['cert', 'ified'].join('') + '\\b', 'i');
  const selfCompliantRe = /\b(is|are|currently|fully|100%|hipaa|soc\s*2|iso\s*27001|gdpr|dpdp)\s+compliant\b/i;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const rel = path.relative(rootDir, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let l = 0; l < lines.length; l++) {
      const line = lines[l];
      if (restrictedClaimRe.test(line)) {
        errors.push(rel + ':' + (l + 1) + ': prohibited compliance claim found');
      }
      if (selfCompliantRe.test(line) && !/\bnon-compliant\b/i.test(line) && !/\bnot\s+(?:hipaa|soc\s*2|iso\s*27001|gdpr|dpdp)?\s*compliant\b/i.test(line)) {
        errors.push(rel + ':' + (l + 1) + ': prohibited compliance claim found ("' + line.trim().slice(0, 80) + '")');
      }
    }
  }
  return errors;
}

function checkStatusConsistency(rootDir, controlMap) {
  const errors = [];
  const complianceDir = path.join(rootDir, 'docs', 'compliance');
  const files = walkFiles(complianceDir, '.md');
  // Matches markdown inline status references like: CTRL-01 (`partial`) or | CTRL-01 | ... | `partial` |
  const inlineRefRe = /\b(CTRL-\d{2,})\b[^|\r\n]*?\(`(met|partial|missing|org-process)`\)/g;
  const tableRowRe = /^\|\s*`?(CTRL-\d{2,})`?\s*\|[^|\r\n]*\|\s*`?(met|partial|missing|org-process)`?\s*\|/;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const rel = path.relative(rootDir, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let l = 0; l < lines.length; l++) {
      const line = lines[l];
      let match;
      inlineRefRe.lastIndex = 0;
      while ((match = inlineRefRe.exec(line)) !== null) {
        const cid = match[1];
        const status = match[2];
        if (!controlMap[cid]) {
          errors.push(rel + ':' + (l + 1) + ': references unknown control ' + cid);
        } else if (controlMap[cid].status !== status) {
          errors.push(rel + ':' + (l + 1) + ': status drift for ' + cid + ' (doc says "' + status + '", controls.yaml says "' + controlMap[cid].status + '")');
        }
      }
      const rowMatch = line.match(tableRowRe);
      if (rowMatch) {
        const cid = rowMatch[1];
        const status = rowMatch[2];
        if (!controlMap[cid]) {
          errors.push(rel + ':' + (l + 1) + ': table references unknown control ' + cid);
        } else if (controlMap[cid].status !== status) {
          errors.push(rel + ':' + (l + 1) + ': table status drift for ' + cid + ' (doc says "' + status + '", controls.yaml says "' + controlMap[cid].status + '")');
        }
      }
    }
  }
  return errors;
}

function runChecks(options) {
  const rootDir = (options && options.rootDir) ? path.resolve(options.rootDir) : path.resolve(__dirname, '../..');
  const errors = [];
  let doc = null;

  try {
    doc = loadControls(rootDir);
  } catch (err) {
    return { ok: false, errors: [err.message], summary: null };
  }

  const schemaErrors = validateControlsDoc(doc, rootDir);
  for (let i = 0; i < schemaErrors.length; i++) errors.push(schemaErrors[i]);

  const controlMap = {};
  const controls = Array.isArray(doc.controls) ? doc.controls : [];
  for (let i = 0; i < controls.length; i++) {
    if (controls[i] && controls[i].id) {
      controlMap[controls[i].id] = controls[i];
    }
  }

  const policyErrors = validatePolicies(rootDir, controlMap);
  for (let i = 0; i < policyErrors.length; i++) errors.push(policyErrors[i]);

  const claimErrors = checkProhibitedClaims(rootDir);
  for (let i = 0; i < claimErrors.length; i++) errors.push(claimErrors[i]);

  const driftErrors = checkStatusConsistency(rootDir, controlMap);
  for (let i = 0; i < driftErrors.length; i++) errors.push(driftErrors[i]);

  return {
    ok: errors.length === 0,
    errors: errors,
    summary: summarizeStatuses(controls),
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let rootDir = path.resolve(__dirname, '../..');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root' && args[i + 1]) {
      rootDir = path.resolve(args[++i]);
    }
  }
  const result = runChecks({ rootDir: rootDir });
  if (!result.ok) {
    console.error('Compliance check FAILED (' + result.errors.length + ' issue(s)):');
    for (let i = 0; i < result.errors.length; i++) {
      console.error('  - ' + result.errors[i]);
    }
    process.exit(1);
  }
  console.log('Compliance check PASSED:', JSON.stringify(result.summary));
}

module.exports = {
  runChecks: runChecks,
  validatePolicies: validatePolicies,
  checkProhibitedClaims: checkProhibitedClaims,
  checkStatusConsistency: checkStatusConsistency,
};
