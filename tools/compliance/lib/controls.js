'use strict';

const fs = require('fs');
const path = require('path');
const { parseYaml } = require('./yaml');

const VALID_STATUSES = ['met', 'partial', 'missing', 'org-process'];
const FRAMEWORK_KEYS = ['hipaa', 'soc2', 'iso27001', 'gdpr', 'dpdp', 'asvs'];

function loadControls(rootDir) {
  const controlsPath = path.join(rootDir, 'docs', 'compliance', 'controls.yaml');
  if (!fs.existsSync(controlsPath)) {
    throw new Error('Missing docs/compliance/controls.yaml');
  }
  const raw = fs.readFileSync(controlsPath, 'utf8');
  return parseYaml(raw);
}

function normalizeTestEntry(entry) {
  if (typeof entry === 'string') return { file: entry, name: null };
  if (entry && typeof entry === 'object') return { file: entry.file || '', name: entry.name || null };
  return { file: '', name: null };
}

function resolveSafeRepoPath(rootDir, relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  if (path.isAbsolute(relPath)) return null;
  const resolved = path.resolve(rootDir, relPath);
  const rootWithSep = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  if (resolved !== rootDir && !resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

function verifyControlPaths(control, rootDir) {
  const missing = [];
  const verified = [];

  const checkPath = function (relPath, kind, expectedText) {
    const abs = resolveSafeRepoPath(rootDir, relPath);
    if (!abs || !fs.existsSync(abs)) {
      missing.push({ kind: kind, path: relPath || '(empty)', reason: 'File not found' });
      return;
    }
    if (expectedText) {
      const content = fs.readFileSync(abs, 'utf8');
      if (content.indexOf(expectedText) === -1) {
        missing.push({
          kind: kind,
          path: relPath,
          reason: 'Expected test name not found: ' + expectedText,
        });
        return;
      }
    }
    verified.push({ kind: kind, path: relPath });
  };

  if (control.policy) {
    checkPath(control.policy, 'policy');
  }

  const files = (control.evidence && Array.isArray(control.evidence.files)) ? control.evidence.files : [];
  for (let i = 0; i < files.length; i++) {
    checkPath(files[i], 'evidence-file');
  }

  const tests = (control.evidence && Array.isArray(control.evidence.tests)) ? control.evidence.tests : [];
  for (let i = 0; i < tests.length; i++) {
    const t = normalizeTestEntry(tests[i]);
    checkPath(t.file, 'evidence-test', t.name);
  }

  return { verified: verified, missing: missing };
}

function validateControlsDoc(doc, rootDir) {
  const errors = [];
  if (!doc || typeof doc !== 'object') {
    return ['controls.yaml must parse to an object'];
  }
  if (!doc.schemaVersion) errors.push('Missing top-level schemaVersion');
  if (!Array.isArray(doc.controls) || doc.controls.length === 0) {
    errors.push('controls must be a non-empty array');
    return errors;
  }

  const seenIds = {};
  for (let i = 0; i < doc.controls.length; i++) {
    const c = doc.controls[i];
    const label = (c && c.id) ? c.id : 'controls[' + i + ']';
    if (!c || typeof c !== 'object') {
      errors.push(label + ' must be an object');
      continue;
    }
    if (!c.id || !/^CTRL-\d{2,}$/.test(String(c.id))) {
      errors.push(label + ': invalid or missing id (expected CTRL-XX)');
    } else if (seenIds[c.id]) {
      errors.push('Duplicate control id: ' + c.id);
    } else {
      seenIds[c.id] = true;
    }

    if (!c.title || typeof c.title !== 'string') errors.push(label + ': missing title');
    if (!c.category || typeof c.category !== 'string') errors.push(label + ': missing category');
    if (VALID_STATUSES.indexOf(c.status) === -1) {
      errors.push(label + ': invalid status "' + c.status + '" (expected ' + VALID_STATUSES.join('|') + ')');
    }
    if (!c.summary || typeof c.summary !== 'string') errors.push(label + ': missing summary');
    if (!Array.isArray(c.gaps)) errors.push(label + ': gaps must be an array');

    if (!c.frameworks || typeof c.frameworks !== 'object') {
      errors.push(label + ': missing frameworks mapping');
    } else {
      for (let f = 0; f < FRAMEWORK_KEYS.length; f++) {
        const fk = FRAMEWORK_KEYS[f];
        if (!Array.isArray(c.frameworks[fk])) {
          errors.push(label + ': frameworks.' + fk + ' must be an array');
        }
      }
    }

    if (!c.evidence || typeof c.evidence !== 'object') {
      errors.push(label + ': missing evidence object');
    } else {
      if (!Array.isArray(c.evidence.files)) errors.push(label + ': evidence.files must be an array');
      if (!Array.isArray(c.evidence.tests)) errors.push(label + ': evidence.tests must be an array');
      if (c.status === 'met' && c.evidence.files && c.evidence.files.length === 0) {
        errors.push(label + ': met control must reference at least one evidence file');
      }
    }

    if (!c.policy || typeof c.policy !== 'string') errors.push(label + ': missing policy doc link');
    if (!c.evidenceCommandId || typeof c.evidenceCommandId !== 'string') errors.push(label + ': missing evidenceCommandId');
    if (!c.owner || typeof c.owner !== 'string') errors.push(label + ': missing owner');
    if (!c.reviewDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.reviewDate))) {
      errors.push(label + ': reviewDate must be YYYY-MM-DD');
    }

    if (rootDir) {
      const check = verifyControlPaths(c, rootDir);
      for (let m = 0; m < check.missing.length; m++) {
        const miss = check.missing[m];
        errors.push(label + ' (' + miss.kind + '): ' + miss.path + ' — ' + miss.reason);
      }
    }
  }

  return errors;
}

function summarizeStatuses(controls) {
  const counts = { total: 0, met: 0, partial: 0, missing: 0, 'org-process': 0 };
  const list = Array.isArray(controls) ? controls : [];
  for (let i = 0; i < list.length; i++) {
    const status = list[i] && list[i].status;
    counts.total += 1;
    if (Object.prototype.hasOwnProperty.call(counts, status)) {
      counts[status] += 1;
    }
  }
  return counts;
}

function csvEscape(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function formatFrameworks(fw) {
  if (!fw) return '';
  const parts = [];
  if (fw.hipaa && fw.hipaa.length) parts.push('HIPAA: ' + fw.hipaa.join(', '));
  if (fw.soc2 && fw.soc2.length) parts.push('SOC2: ' + fw.soc2.join(', '));
  if (fw.iso27001 && fw.iso27001.length) parts.push('ISO: ' + fw.iso27001.join(', '));
  if (fw.gdpr && fw.gdpr.length) parts.push('GDPR: ' + fw.gdpr.join(', '));
  if (fw.dpdp && fw.dpdp.length) parts.push('DPDP: ' + fw.dpdp.join(', '));
  if (fw.asvs && fw.asvs.length) parts.push('ASVS: ' + fw.asvs.join(', '));
  return parts.join('; ');
}

function renderControlsMarkdown(doc, rootDir) {
  const controls = doc.controls || [];
  const counts = summarizeStatuses(controls);
  const lines = [
    '# Control Matrix (Generated from `docs/compliance/controls.yaml`)',
    '',
    '- **Total Controls:** ' + counts.total,
    '- **Met:** ' + counts.met,
    '- **Partial:** ' + counts.partial,
    '- **Missing:** ' + counts.missing,
    '- **Org-Process:** ' + counts['org-process'],
    '',
    '| ID | Control | Category | Status | Frameworks | Policy | Evidence Paths | Missing Paths | Owner | Review Date |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];

  for (let i = 0; i < controls.length; i++) {
    const c = controls[i];
    const verification = verifyControlPaths(c, rootDir);
    const files = (c.evidence && c.evidence.files) ? c.evidence.files : [];
    const tests = (c.evidence && c.evidence.tests) ? c.evidence.tests.map(function (t) {
      const n = normalizeTestEntry(t);
      return n.name ? n.file + ' (' + n.name + ')' : n.file;
    }) : [];
    const evList = files.concat(tests).map(function (p) { return '`' + p + '`'; }).join('<br>');
    const missingText = verification.missing.length === 0
      ? 'None'
      : verification.missing.map(function (m) { return 'MISSING: `' + m.path + '` (' + m.reason + ')'; }).join('<br>');

    lines.push([
      c.id,
      c.title,
      c.category,
      '`' + c.status + '`',
      formatFrameworks(c.frameworks),
      '`' + c.policy + '`',
      evList || '—',
      missingText,
      c.owner,
      c.reviewDate,
    ].map(function (cell) { return String(cell).replace(/\|/g, '\\|'); }).join(' | '));
    lines[lines.length - 1] = '| ' + lines[lines.length - 1] + ' |';
  }

  lines.push('');
  return lines.join('\n');
}

function renderControlsCsv(doc, rootDir) {
  const controls = doc.controls || [];
  const headers = [
    'id',
    'title',
    'category',
    'status',
    'hipaa',
    'soc2',
    'iso27001',
    'gdpr',
    'dpdp',
    'asvs',
    'evidence_files',
    'evidence_tests',
    'missing_paths',
    'policy',
    'evidence_command_id',
    'owner',
    'review_date',
    'summary',
  ];
  const rows = [headers.join(',')];

  for (let i = 0; i < controls.length; i++) {
    const c = controls[i];
    const fw = c.frameworks || {};
    const verification = verifyControlPaths(c, rootDir);
    const files = (c.evidence && c.evidence.files) ? c.evidence.files.join('; ') : '';
    const tests = (c.evidence && c.evidence.tests) ? c.evidence.tests.map(function (t) {
      const n = normalizeTestEntry(t);
      return n.name ? n.file + '::' + n.name : n.file;
    }).join('; ') : '';
    const missing = verification.missing.map(function (m) { return m.path; }).join('; ');

    rows.push([
      c.id,
      c.title,
      c.category,
      c.status,
      (fw.hipaa || []).join('; '),
      (fw.soc2 || []).join('; '),
      (fw.iso27001 || []).join('; '),
      (fw.gdpr || []).join('; '),
      (fw.dpdp || []).join('; '),
      (fw.asvs || []).join('; '),
      files,
      tests,
      missing,
      c.policy,
      c.evidenceCommandId,
      c.owner,
      c.reviewDate,
      c.summary,
    ].map(csvEscape).join(','));
  }

  return rows.join('\n') + '\n';
}

module.exports = {
  VALID_STATUSES: VALID_STATUSES,
  FRAMEWORK_KEYS: FRAMEWORK_KEYS,
  loadControls: loadControls,
  verifyControlPaths: verifyControlPaths,
  validateControlsDoc: validateControlsDoc,
  summarizeStatuses: summarizeStatuses,
  renderControlsMarkdown: renderControlsMarkdown,
  renderControlsCsv: renderControlsCsv,
  normalizeTestEntry: normalizeTestEntry,
};
