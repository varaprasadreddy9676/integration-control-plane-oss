'use strict';

// Local call to this gateway's own post-restart check.
// Run after every restart or deploy, inside the backend container:
//   node src/scripts/post-restart-gate.js [observeSeconds]
// Prints each check and exits 1 when any fails, so a deploy can stop on it.
const port = process.env.PORT || 3545;
const prefix = process.env.API_PREFIX || '/api/v1';
const observe = Number(process.argv[2] ?? 60);

(async () => {
  const res = await fetch(`http://127.0.0.1:${port}${prefix}/internal/post-restart-gate?observeSeconds=${observe}`);
  const body = await res.json().catch(() => ({ ok: false, checks: [{ name: 'gate', ok: false, detail: `HTTP ${res.status}` }] }));
  for (const check of body.checks || []) console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name.padEnd(12)} ${check.detail}`);
  console.log(body.ok ? `\nPost-restart check passed${body.paused ? ' (sending is paused)' : ''}` : '\nPost-restart check FAILED');
  process.exit(body.ok ? 0 : 1);
})().catch((error) => { console.error(`Post-restart check could not run: ${error.message}`); process.exit(1); });
