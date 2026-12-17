'use strict';

jest.mock('../../src/services/connection-profiles', () => ({ resolveProfile: jest.fn() }));
jest.mock('../../src/services/gateway-secrets', () => ({ getSecret: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));
jest.mock('../../src/config', () => ({ security: { allowNodeProcessJobs: true } }));

const { EventEmitter } = require('events');
const fs = require('fs');
const childProcess = require('child_process');

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  return { ...actual, spawn: jest.fn(actual.spawn) };
});

let runner;
let preparer;
const jobIds = [];
const newId = () => { const id = `deps-test-${Date.now()}-${jobIds.length}`; jobIds.push(id); return id; };
const job = (extra = {}) => ({ _id: newId(), orgId: 33, script: "console.log('ran');", dependencies: [{ name: 'left-pad', version: '1.3.0' }], ...extra });

/** Make npm "succeed" or "fail" without touching the network; on success create node_modules like npm would. */
function fakeNpm({ ok }) {
  childProcess.spawn.mockImplementationOnce((_cmd, _args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = jest.fn();
    setImmediate(() => {
      if (ok) fs.mkdirSync(`${options.cwd}/node_modules`, { recursive: true });
      child.stdout.emit('data', Buffer.from(ok ? 'added 1 package' : 'npm ERR! network'));
      child.emit('close', ok ? 0 : 1);
    });
    return child;
  });
}

beforeAll(() => {
  runner = require('../../src/services/node-script-runner');
  preparer = require('../../src/services/script-job-dependencies');
});
afterEach(() => {
  childProcess.spawn.mockClear();
  for (const id of jobIds.splice(0)) fs.rmSync(runner.getJobDir(id), { recursive: true, force: true });
});

describe('script job dependencies are installed when they are missing', () => {
  it('reports "not ready" until an install has succeeded, then "ready"', async () => {
    const j = job();
    expect(runner.dependenciesReady(j)).toBe(false);
    fakeNpm({ ok: true });
    const result = await runner.installDependencies(j);
    expect(result.success).toBe(true);
    expect(runner.dependenciesReady(j)).toBe(true);
  });

  it('is not ready again when the declared packages change', async () => {
    const j = job();
    fakeNpm({ ok: true });
    await runner.installDependencies(j);
    expect(runner.dependenciesReady({ ...j, dependencies: [{ name: 'left-pad', version: '1.2.0' }] })).toBe(false);
  });

  it('a job with no dependencies is always ready and never runs npm', async () => {
    const j = job({ dependencies: [] });
    expect(runner.dependenciesReady(j)).toBe(true);
    const out = await runner.ensureDependencies(j);
    expect(out).toMatchObject({ success: true, skipped: true });
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('a failed install leaves the job not ready (and clears an older ready mark)', async () => {
    const j = job();
    fakeNpm({ ok: true });
    await runner.installDependencies(j);
    fakeNpm({ ok: false });
    const result = await runner.installDependencies({ ...j, dependencies: [{ name: 'left-pad', version: '9.9.9' }] });
    expect(result.success).toBe(false);
    expect(runner.dependenciesReady(j)).toBe(false);
  });

  it('ensureDependencies installs once, then skips', async () => {
    const j = job();
    fakeNpm({ ok: true });
    const first = await runner.ensureDependencies(j);
    expect(first.success).toBe(true);
    expect(first.skipped).toBeUndefined();
    const second = await runner.ensureDependencies(j);
    expect(second.skipped).toBe(true);
    expect(childProcess.spawn).toHaveBeenCalledTimes(1);
  });

  it('a run installs missing packages first, then runs the script', async () => {
    const j = job();
    fakeNpm({ ok: true });
    const result = await runner.runNodeScriptJob(j);
    expect(result.status).toBe('SUCCESS');
    expect(result.scriptLogs.some((l) => String(l.message || l).includes('ran'))).toBe(true);
    expect(runner.dependenciesReady(j)).toBe(true);
  });

  it('a run fails with a plain message, and does not run the script, when packages cannot be installed', async () => {
    const j = job({ script: "console.log('should not run');" });
    fakeNpm({ ok: false });
    const result = await runner.runNodeScriptJob(j);
    expect(result.status).toBe('FAILED');
    expect(result.error).toMatch(/Dependencies could not be installed/);
    expect(result.error).toMatch(/network/);
    expect(result.scriptLogs).toEqual([]);
  });
});

describe('startup preparation of active jobs', () => {
  const fakeDb = (jobs) => ({
    collection: () => ({
      find: (query) => ({
        project: () => ({ toArray: async () => { fakeDb.lastQuery = query; return jobs; } }),
      }),
    }),
  });

  it('starts an install for active jobs whose packages are missing, and leaves ready ones alone', async () => {
    const missing = { _id: 'a', runtime: 'NODE_PROCESS', isActive: true, dependencies: [{ name: 'x' }] };
    const ready = { _id: 'b', runtime: 'NODE_PROCESS', isActive: true, dependencies: [{ name: 'y' }] };
    const trigger = jest.fn();
    const out = await preparer.prepareActiveJobDependencies(fakeDb([missing, ready]), { trigger, isReady: (j) => j._id === 'b' });
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(trigger.mock.calls[0][1]._id).toBe('a');
    expect(out).toEqual({ checked: 2, installing: 1 });
    expect(fakeDb.lastQuery).toMatchObject({ runtime: 'NODE_PROCESS', isActive: true });
  });

  it('does nothing when there are no such jobs', async () => {
    const trigger = jest.fn();
    expect(await preparer.prepareActiveJobDependencies(fakeDb([]), { trigger, isReady: () => false })).toEqual({ checked: 0, installing: 0 });
    expect(trigger).not.toHaveBeenCalled();
  });
});
