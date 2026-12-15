'use strict';

const { applyRules, describeValue, parseRules, rewriteScriptJobEnvironment } = require('../../src/services/script-job-env-rewrite');

function fixture() {
  const jobs = [
    {
      _id: 'j1', name: 'Daily report', orgId: 7, isActive: true, direction: 'SCRIPT_JOB',
      environmentVariables: [
        { key: 'MONGO_URI', secretKey: 's-mongo' },
        { key: 'EMAIL_API_URL', value: 'https://old.example.com/api/v1/email' },
        { key: 'REPORT_MODE', value: 'morning' },
        { key: 'EMPTY', value: '' },
      ],
    },
    { _id: 'j2', name: 'Other job', orgId: 7, isActive: false, direction: 'SCRIPT_JOB', environmentVariables: [{ key: 'DB_HOST', secretKey: 's-host' }] },
  ];
  const secrets = new Map([['s-mongo', 'mongodb://user:hunter2@127.0.0.1:27030/reports'], ['s-host', '127.0.0.1:27030']]);
  const updateOne = jest.fn(async (filter, update) => {
    const job = jobs.find((j) => j._id === filter._id);
    const row = job.environmentVariables.find((r) => r.key === filter['environmentVariables.key']);
    row.value = update.$set['environmentVariables.$.value'];
  });
  const db = { collection: () => ({ find: () => ({ toArray: async () => jobs }), updateOne }) };
  const setSecret = jest.fn(async (key, value) => { secrets.set(key, value); });
  return { jobs, secrets, db, updateOne, setSecret, getSecret: async (key) => secrets.get(key) };
}
const rules = parseRules(['127.0.0.1:27030=>mongodb:27017', 'https://old.example.com/api/v1=>http://127.0.0.1:3545/api/v1']);

describe('script job environment rewrite', () => {
  it('replaces text rule by rule and reports which rules matched', () => {
    expect(applyRules('mongodb://127.0.0.1:27030/x', rules)).toEqual({ value: 'mongodb://mongodb:27017/x', changed: true, matched: [0] });
    expect(applyRules('unrelated', rules).changed).toBe(false);
  });

  it('rejects a malformed rule', () => {
    expect(() => parseRules(['nothing'])).toThrow(/FROM=>TO/);
  });

  it('shows only where a value points, never a password or query string', () => {
    expect(describeValue('mongodb://user:hunter2@host:27017/db?authSource=admin')).toBe('mongodb://host:27017/db');
    expect(describeValue('some-secret-value')).toBe('(value)');
    expect(describeValue('10.1.2.3:3306')).toBe('10.1.2.3:3306');
  });

  it('dry-run reports changes and writes nothing', async () => {
    const f = fixture();
    const report = await rewriteScriptJobEnvironment({ ...f, rules, apply: false });
    expect(report.map((r) => `${r.job}/${r.key}/${r.source}`)).toEqual(['Daily report/MONGO_URI/secret', 'Daily report/EMAIL_API_URL/plain', 'Other job/DB_HOST/secret']);
    expect(report.every((r) => r.applied === false)).toBe(true);
    expect(f.setSecret).not.toHaveBeenCalled();
    expect(f.updateOne).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toContain('hunter2');
  });

  it('commit rewrites plain values on the job and secret values in the store, keeping credentials', async () => {
    const f = fixture();
    await rewriteScriptJobEnvironment({ ...f, rules, apply: true });
    expect(f.secrets.get('s-mongo')).toBe('mongodb://user:hunter2@mongodb:27017/reports');
    expect(f.secrets.get('s-host')).toBe('mongodb:27017');
    expect(f.jobs[0].environmentVariables[1].value).toBe('http://127.0.0.1:3545/api/v1/email');
    expect(f.jobs[0].environmentVariables[2].value).toBe('morning');
  });

  it('can be limited to one job by name', async () => {
    const f = fixture();
    const report = await rewriteScriptJobEnvironment({ ...f, rules, apply: false, jobName: 'other' });
    expect(report.map((r) => r.job)).toEqual(['Other job']);
  });

  it('a second run finds nothing left to change', async () => {
    const f = fixture();
    await rewriteScriptJobEnvironment({ ...f, rules, apply: true });
    expect(await rewriteScriptJobEnvironment({ ...f, rules, apply: false })).toEqual([]);
  });
});
