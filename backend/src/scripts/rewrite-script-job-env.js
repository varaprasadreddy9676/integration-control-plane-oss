'use strict';

// Usage: node src/scripts/rewrite-script-job-env.js --replace 'FROM=>TO' [--replace ...] [--job NAME] [--commit]
//
// After moving an install to a new server, point script jobs at the new
// addresses. Dry-run by default; --commit writes. Credentials are never
// printed: values are shown as scheme://host[:port]/path only.
// Example:
//   node src/scripts/rewrite-script-job-env.js \
//     --replace '127.0.0.1:27030=>mongodb:27017' \
//     --replace 'https://old.example.com/api/v1=>http://127.0.0.1:3545/api/v1'

const mongodb = require('../mongodb');
const { getSecret, setSecret } = require('../services/gateway-secrets');
const { parseRules, rewriteScriptJobEnvironment } = require('../services/script-job-env-rewrite');

function readArgs(argv) {
  const pairs = [];
  let jobName = null;
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--replace') pairs.push(argv[++i]);
    else if (argv[i] === '--job') jobName = argv[++i];
    else if (argv[i] === '--commit') apply = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (pairs.length === 0) throw new Error('Give at least one --replace FROM=>TO');
  return { rules: parseRules(pairs), jobName, apply };
}

(async () => {
  const { rules, jobName, apply } = readArgs(process.argv.slice(2));
  await mongodb.connect();
  const db = await mongodb.getDbSafe();
  const report = await rewriteScriptJobEnvironment({ db, getSecret, setSecret, rules, apply, jobName });
  for (const r of report) {
    console.log(`${r.applied ? 'CHANGED     ' : 'WOULD CHANGE'}  ${r.active ? 'active  ' : 'inactive'}  ${r.job}  ${r.key} [${r.source}]  ${r.before}  ->  ${r.after}`);
  }
  console.log(`\n${report.length} value(s) ${apply ? 'changed' : 'would change (dry-run, nothing written; add --commit)'}`);
  process.exit(0);
})().catch((error) => { console.error(error.message); process.exit(1); });
