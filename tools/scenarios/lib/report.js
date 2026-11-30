'use strict';

const BUG_HINTS = /secret|leak|cross.?tenant|crash|500|hang|timeout|data.?loss|duplicate|parity|trace mismatch/i;

function classify(result) {
  if (result.suspicious) return 'BUG-SUSPECT';
  if (result.unverifiable) return 'FAIL';
  if (result.pass) return 'PASS';
  return result.suspicious || BUG_HINTS.test(`${result.actual || ''} ${result.evidence || ''}`) ? 'BUG-SUSPECT' : 'FAIL';
}

function buildReport(results) {
  const rows = results.map((r) => ({ ...r, classification: classify(r) }));
  const families = [...new Set(rows.map((row) => row.family))].sort();
  const lines = [
    '# Crazy scenarios report', '',
    `Generated: ${new Date().toISOString()}`, '',
    '| ID | Family | Expected | Actual | Result | Evidence | Duration |',
    '|---|---|---|---|---|---|---:|',
    ...rows.map((r) => `| ${cell(r.id)} | ${cell(r.family)} | ${cell(r.expected)} | ${cell(r.actual)} | ${r.classification} | ${cell(r.evidence)} | ${Number(r.durationMs || 0)} ms |`),
    '',
    '## Family totals', '',
    '| Family | Scenarios | PASS | FAIL | BUG-SUSPECT |', '|---|---:|---:|---:|---:|',
    ...families.map((family) => {
      const group = rows.filter((row) => row.family === family);
      return `| ${cell(family)} | ${group.length} | ${group.filter((row) => row.classification === 'PASS').length} | ${group.filter((row) => row.classification === 'FAIL').length} | ${group.filter((row) => row.classification === 'BUG-SUSPECT').length} |`;
    }),
    '',
    `Totals: ${rows.filter((r) => r.classification === 'PASS').length} PASS, ${rows.filter((r) => r.classification === 'FAIL').length} FAIL, ${rows.filter((r) => r.classification === 'BUG-SUSPECT').length} BUG-SUSPECT.`,
    '',
  ];
  return { rows, markdown: lines.join('\n') };
}

function buildDefects(results) {
  const suspects = results.filter((result) => classify(result) === 'BUG-SUSPECT');
  const lines = ['# Scenario defects', '', `Generated: ${new Date().toISOString()}`, ''];
  if (!suspects.length) lines.push('No BUG-SUSPECT scenarios were observed in this run.', '');
  for (const result of suspects) {
    lines.push(`## ${cell(result.id)} (${cell(result.family)})`, '', `Expected: ${cell(result.expected)}`, '', `Actual: ${cell(result.actual)}`, '', `Evidence: ${cell(result.evidence)}`, '');
    if (result.repro) lines.push('Minimal repro:', '', '```json', JSON.stringify(result.repro, null, 2), '```', '');
    else lines.push('Minimal repro: see scenario file and recorded request evidence above.', '');
  }
  return lines.join('\n');
}

function cell(value) { return String(value ?? '').replace(/[|\r\n]+/g, ' ').slice(0, 500); }

module.exports = { classify, buildReport, buildDefects };
