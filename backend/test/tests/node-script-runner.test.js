'use strict';

jest.mock('../../src/services/connection-profiles', () => ({
  resolveProfile: jest.fn(),
}));
jest.mock('../../src/services/gateway-secrets', () => ({
  getSecret: jest.fn(),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn() }));
jest.mock('../../src/config', () => ({ security: { allowNodeProcessJobs: true } }));

const fs = require('fs');
const os = require('os');
const path = require('path');

describe('node-script-runner', () => {
  let runner;
  let tmpRoot;

  beforeAll(() => {
    jest.resetModules();
    runner = require('../../src/services/node-script-runner');
  });

  afterEach(() => {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test('normalizeDependencies keeps only valid npm package names', () => {
    const deps = runner.normalizeDependencies([
      { name: 'axios', version: '^1.6.0' },
      { name: '@scope/pkg', version: '2.0.0' },
      { name: 'rm -rf /', version: '1.0.0' },
      { name: '', version: '1.0.0' },
    ]);
    expect(deps).toEqual({ axios: '^1.6.0', '@scope/pkg': '2.0.0' });
  });

  test('caps requested child heap size at the safe server ceiling', () => {
    expect(runner.clampMemoryLimit(4096)).toBe(256);
    expect(runner.clampMemoryLimit(128)).toBe(128);
    expect(runner.clampMemoryLimit(8)).toBe(256);
  });

  test('runNodeScriptJob captures console.log output and reports SUCCESS', async () => {
    const jobId = 'test-job-' + Date.now();
    const jobConfig = {
      _id: jobId,
      orgId: 33,
      script: "console.log('hello from script'); console.error('warn line');",
      timeoutMs: 5000,
      environmentVariables: [],
      connections: {},
    };

    const result = await runner.runNodeScriptJob(jobConfig);
    tmpRoot = runner.getJobDir(jobId);

    expect(result.status).toBe('SUCCESS');
    expect(result.scriptLogs.some((l) => l.message.includes('hello from script'))).toBe(true);
    expect(result.scriptLogs.some((l) => l.level === 'error' && l.message.includes('warn line'))).toBe(true);
  });

  test('runNodeScriptJob reports output while the script is still running', async () => {
    const jobId = 'test-job-live-' + Date.now();
    const jobConfig = {
      _id: jobId,
      orgId: 33,
      // Prints, then stays alive longer than the 2s reporting interval, then prints again.
      script: "console.log('first line'); setTimeout(() => console.log('second line'), 3500);",
      timeoutMs: 15000,
    };
    const reports = [];

    const result = await runner.runNodeScriptJob(jobConfig, { onProgress: (logs) => reports.push(logs.map((l) => l.message)) });
    tmpRoot = runner.getJobDir(jobId);

    expect(result.status).toBe('SUCCESS');
    // The first line was reported before the script finished, i.e. before the second line existed.
    expect(reports.length).toBeGreaterThan(0);
    expect(reports[0]).toContain('first line');
    expect(reports[0]).not.toContain('second line');
  }, 20000);

  test('a failing progress callback never affects the job', async () => {
    const jobId = 'test-job-live-throws-' + Date.now();
    const jobConfig = { _id: jobId, orgId: 33, script: "console.log('x'); setTimeout(() => {}, 2600);", timeoutMs: 15000 };
    let calls = 0;

    const result = await runner.runNodeScriptJob(jobConfig, {
      onProgress: () => {
        calls += 1;
        throw new Error('database unavailable');
      },
    });
    tmpRoot = runner.getJobDir(jobId);

    expect(calls).toBeGreaterThan(0);
    expect(result.status).toBe('SUCCESS');
  }, 20000);

  describe('createLiveOutputReporter', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('reports only when there is new output, once per interval', () => {
      const logs = [];
      const seen = [];
      const reporter = runner.createLiveOutputReporter(logs, (copy) => seen.push(copy.length), 1000);

      jest.advanceTimersByTime(3000);
      expect(seen).toEqual([]); // nothing printed yet

      logs.push({ level: 'info', message: 'a', ts: 't' });
      logs.push({ level: 'info', message: 'b', ts: 't' });
      jest.advanceTimersByTime(1000);
      expect(seen).toEqual([2]); // both lines in one report

      jest.advanceTimersByTime(3000);
      expect(seen).toEqual([2]); // unchanged: not repeated

      logs.push({ level: 'info', message: 'c', ts: 't' });
      jest.advanceTimersByTime(1000);
      expect(seen).toEqual([2, 3]);
      reporter.stop();
    });

    test('hands over a copy, so later output does not change what was reported', () => {
      const logs = [{ level: 'info', message: 'a', ts: 't' }];
      let copy;
      runner.createLiveOutputReporter(logs, (c) => (copy = c), 1000);
      jest.advanceTimersByTime(1000);
      logs.push({ level: 'info', message: 'b', ts: 't' });
      expect(copy).toHaveLength(1);
    });

    test('stops reporting after stop()', () => {
      const logs = [{ level: 'info', message: 'a', ts: 't' }];
      const onProgress = jest.fn();
      const reporter = runner.createLiveOutputReporter(logs, onProgress, 1000);
      reporter.stop();
      jest.advanceTimersByTime(5000);
      expect(onProgress).not.toHaveBeenCalled();
    });

    test('swallows a callback that throws or rejects', async () => {
      const logs = [{ level: 'info', message: 'a', ts: 't' }];
      runner.createLiveOutputReporter(logs, () => Promise.reject(new Error('db down')), 1000);
      runner.createLiveOutputReporter(logs, () => {
        throw new Error('sync boom');
      }, 1000);
      expect(() => jest.advanceTimersByTime(1000)).not.toThrow();
    });

    test('is a no-op without a callback', () => {
      expect(() => runner.createLiveOutputReporter([], undefined).stop()).not.toThrow();
    });
  });

  test('runNodeScriptJob reports FAILED on non-zero exit', async () => {
    const jobId = 'test-job-fail-' + Date.now();
    const jobConfig = {
      _id: jobId,
      orgId: 33,
      script: "throw new Error('boom');",
      timeoutMs: 5000,
    };

    const result = await runner.runNodeScriptJob(jobConfig);
    tmpRoot = runner.getJobDir(jobId);

    expect(result.status).toBe('FAILED');
  });

  test('runNodeScriptJob kills a script that exceeds its timeout', async () => {
    const jobId = 'test-job-timeout-' + Date.now();
    const jobConfig = {
      _id: jobId,
      orgId: 33,
      script: 'setInterval(() => {}, 1000);',
      timeoutMs: 500,
    };

    const result = await runner.runNodeScriptJob(jobConfig);
    tmpRoot = runner.getJobDir(jobId);

    expect(result.status).toBe('TIMEOUT');
  }, 10000);

  test('resolveEnvironmentVariables exposes connection profile fields as prefixed env vars', async () => {
    const { resolveProfile } = require('../../src/services/connection-profiles');
    resolveProfile.mockResolvedValue({
      config: { host: '1.2.3.4', port: 3306, user: 'u', password: 'p', database: 'd' },
    });

    const jobId = 'test-job-env-' + Date.now();
    const jobConfig = {
      _id: jobId,
      orgId: 33,
      script: 'console.log(process.env.MYSQL_HOST, process.env.MYSQL_PASSWORD);',
      timeoutMs: 5000,
      connections: { mysql: 'some-profile' },
    };

    const result = await runner.runNodeScriptJob(jobConfig);
    tmpRoot = runner.getJobDir(jobId);

    expect(result.status).toBe('SUCCESS');
    expect(result.scriptLogs.some((l) => l.message.includes('1.2.3.4 p'))).toBe(true);
  });
});
