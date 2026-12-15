'use strict';

/**
 * Moving an install to a new server changes the addresses a script job's
 * environment points at (a database on "localhost", the public URL of this
 * same gateway, a host that only the old server could reach). This finds the
 * values that contain a given text and replaces it, in both places a job keeps
 * its environment: plain values on the job, and encrypted values in the
 * secrets store.
 *
 * Dry-run by default: it reports what would change, and never prints a
 * password: values are shown only as scheme://host[:port]/path.
 */

/** Replace every `from` with `to`, rule by rule. Returns the new value and which rules matched. */
function applyRules(value, rules) {
  let next = String(value);
  const matched = [];
  rules.forEach((rule, index) => {
    if (rule.from && next.includes(rule.from)) {
      next = next.split(rule.from).join(rule.to);
      matched.push(index);
    }
  });
  return { value: next, changed: next !== String(value), matched };
}

/** What a value points at, with no credentials and no query string. */
function describeValue(value) {
  const text = String(value);
  const url = text.match(/^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/?#\s,]+)([^?#\s]*)/i);
  if (url) return `${url[1]}://${url[2]}${url[3] === '/' ? '' : url[3]}`;
  return /^[\w.-]+(:\d+)?$/.test(text) && !/pass|secret|token|key/i.test(text) ? text : '(value)';
}

function parseRules(pairs) {
  return pairs.map((pair) => {
    const at = pair.indexOf('=>');
    if (at <= 0) throw new Error(`Rule "${pair}" must look like FROM=>TO`);
    return { from: pair.slice(0, at), to: pair.slice(at + 2) };
  });
}

/**
 * @param {object} deps
 * @param {object} deps.db            Mongo database
 * @param {Function} deps.getSecret   (key, orgId) => value | null
 * @param {Function} deps.setSecret   (key, value, orgId) => void
 * @param {Array<{from:string,to:string}>} deps.rules
 * @param {boolean} [deps.apply]      write the changes (default: report only)
 * @param {string}  [deps.jobName]    only jobs whose name contains this text
 */
async function rewriteScriptJobEnvironment({ db, getSecret, setSecret, rules, apply = false, jobName = null }) {
  const filter = { direction: 'SCRIPT_JOB' };
  const jobs = await db.collection('integration_configs').find(filter).toArray();
  const report = [];
  for (const job of jobs) {
    if (jobName && !String(job.name || '').toLowerCase().includes(String(jobName).toLowerCase())) continue;
    for (const row of job.environmentVariables || []) {
      const key = String(row?.key || '').trim();
      if (!key) continue;
      const plain = row.value !== undefined && row.value !== null;
      let current = plain ? String(row.value) : null;
      if (!plain && row.secretKey) {
        try { current = await getSecret(row.secretKey, job.orgId); } catch (_error) { current = null; }
      }
      if (current === null || current === undefined || current === '') continue;
      const result = applyRules(current, rules);
      if (!result.changed) continue;
      const entry = {
        job: job.name, orgId: job.orgId, active: job.isActive !== false, key, source: plain ? 'plain' : 'secret',
        rules: result.matched, before: describeValue(current), after: describeValue(result.value), applied: false,
      };
      if (apply) {
        if (plain) {
          await db.collection('integration_configs').updateOne(
            { _id: job._id, 'environmentVariables.key': key },
            { $set: { 'environmentVariables.$.value': result.value, 'environmentVariables.$.updatedAt': new Date() } }
          );
        } else {
          await setSecret(row.secretKey, result.value, job.orgId);
        }
        entry.applied = true;
      }
      report.push(entry);
    }
  }
  return report;
}

module.exports = { applyRules, describeValue, parseRules, rewriteScriptJobEnvironment };
