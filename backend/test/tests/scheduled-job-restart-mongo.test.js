'use strict';

// Scheduled jobs across restarts, crashes and a second process. Needs STAGE_MONGO_TEST_URI.
const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `scheduled_restart_${process.pid}`;
}

const mockRaise = jest.fn(async () => {});
const mockDataSource = jest.fn();
const mockWakeups = [];
const mockConnection = { query: jest.fn(), release: jest.fn() };
jest.mock('../../src/services/notifications/raise-alert', () => ({ raiseAlert: (...args) => mockRaise(...args) }));
jest.mock('../../src/services/data-source-executor', () => ({ executeDataSource: (...args) => mockDataSource(...args), replaceVariables: (query) => query }));
jest.mock('../../src/services/mongo-change-wakeup', () => ({
  createMongoChangeWakeup: (options) => {
    mockWakeups.push(options);
    return { start() {}, async stop() {} };
  },
}));
jest.mock('../../src/db', () => ({ getConnection: async () => mockConnection, isConfigured: () => true }));

const mongodb = require('../../src/mongodb');
const { ScheduledJobWorker } = require('../../src/processor/scheduled-job-worker');
const ticks = require('../../src/processor/scheduled-job-ticks');

jest.setTimeout(30000);
const MINUTE = 60_000;
const ORG = 4400;
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check) => {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await settle(50);
  }
  throw new Error('condition was not reached');
};

describe('missedRuns', () => {
  const at = (text) => new Date(text);
  it('finds the times of a cron schedule in its own time zone', () => {
    const daily = { expression: '0 6 * * *', timezone: 'Asia/Kolkata' };
    expect(ticks.missedRuns(daily, at('2026-03-01T00:30:00Z'), at('2026-03-03T01:00:00Z'))).toEqual({
      first: at('2026-03-02T00:30:00Z'), last: at('2026-03-03T00:30:00Z'), count: 2, next: at('2026-03-04T00:30:00Z'),
    });
    expect(ticks.missedRuns(daily, at('2026-03-01T00:30:00Z'), at('2026-03-01T23:00:00Z'))).toBeNull();
  });
  it('stops counting for a very frequent job after a long time down', () => {
    expect(ticks.missedRuns({ expression: '* * * * *' }, at('2026-01-01T00:00:00Z'), at('2026-03-01T00:00:00Z')).count).toBe(1000);
  });
});

describeMongo('scheduled jobs across restarts (MongoDB)', () => {
  let db;
  let workers;
  const col = (name) => db.collection(name);

  beforeAll(async () => { db = await mongodb.connect(); });
  afterAll(async () => { await db.dropDatabase(); await mongodb.close(); });
  beforeEach(async () => {
    workers = [];
    mockWakeups.length = 0;
    mockRaise.mockClear();
    mockDataSource.mockReset().mockResolvedValue([{ id: 1 }]);
    mockConnection.query.mockReset().mockResolvedValue([{ affectedRows: 1 }]);
    mockConnection.release.mockReset();
    await Promise.all(['integration_configs', 'scheduled_job_logs', 'scheduled_job_locks', 'scheduled_job_ticks', 'scheduled_job_state', 'execution_logs'].map((name) => col(name).deleteMany({})));
  });
  afterEach(async () => { await Promise.all(workers.map((worker) => worker.stop({ waitMs: 2000 }))); });

  const newWorker = () => {
    const worker = new ScheduledJobWorker();
    workers.push(worker);
    return worker;
  };
  const addJob = async (extra = {}) => {
    const job = {
      orgId: ORG, name: 'Nightly sync', direction: 'SCHEDULED', isActive: true, dataSource: { type: 'SQL' },
      schedule: { type: 'CRON', expression: '0 6 * * *', timezone: 'UTC' },
      destinationType: 'MONGODB_WRITE', destination: { collection: 'job_output' }, transformation: { mode: 'SCRIPT', script: 'return { ok: true };' }, transformationMode: 'SCRIPT',
      createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'), ...extra,
    };
    return { ...job, _id: (await col('integration_configs').insertOne(job)).insertedId };
  };
  const logs = (job) => col('scheduled_job_logs').find({ integrationId: job._id }).sort({ startedAt: 1 }).toArray();
  const state = (job) => col('scheduled_job_state').findOne({ _id: String(job._id) });

  describe('credentials', () => {
    it('reads an edited job again instead of using the encrypted document of the change stream', async () => {
      const job = await addJob({ outgoingAuthType: 'BEARER', outgoingAuthConfig: { token: 'plain-token' } });
      const worker = newWorker();
      await worker.start();
      worker.scheduleJob = jest.fn();
      const { onChange } = mockWakeups[0];
      await onChange({ operationType: 'update', documentKey: { _id: job._id }, fullDocument: { ...job, outgoingAuthConfig: { token: 'enc:v1:ciphertext' } } });
      expect(worker.scheduleJob).toHaveBeenCalledTimes(1);
      expect(worker.scheduleJob.mock.calls[0][0].outgoingAuthConfig).toEqual({ token: 'plain-token' });

      worker.unscheduleJob = jest.fn();
      await col('integration_configs').updateOne({ _id: job._id }, { $set: { isActive: false } });
      await onChange({ operationType: 'update', documentKey: { _id: job._id }, fullDocument: job });
      await onChange({ operationType: 'delete', documentKey: { _id: job._id } });
      expect(worker.unscheduleJob.mock.calls).toEqual([[String(job._id)], [String(job._id)]]);
    });
  });

  describe('SQL_WRITE', () => {
    it('gives the connection back, also when the query fails', async () => {
      const worker = newWorker();
      const send = () => worker.dispatchToDestination({ destinationType: 'SQL_WRITE', jobConfig: { orgId: ORG, destination: { query: 'INSERT' } }, payload: {} });
      await expect(send()).resolves.toMatchObject({ status: 200 });
      mockConnection.query.mockRejectedValueOnce(new Error('syntax'));
      await expect(send()).rejects.toThrow('syntax');
      expect(mockConnection.release).toHaveBeenCalledTimes(2);
    });
  });

  describe('one run per scheduled time', () => {
    it('lets one of two processes run a tick', async () => {
      const job = await addJob();
      const at = new Date('2026-05-01T06:00:00Z');
      await Promise.all([newWorker().runTick(job, at), newWorker().runTick(job, at)]);
      expect(await logs(job)).toHaveLength(1);
      expect(await col('scheduled_job_ticks').findOne({ _id: `${job._id}:2026-05-01T06:00:00.000Z` })).toMatchObject({ expiresAt: expect.any(Date) });
      await newWorker().runTick(job, new Date('2026-05-02T06:00:00Z'));
      expect(await logs(job)).toHaveLength(2);
    });

    it('creates the index that expires the claims', async () => {
      await mongodb.ensureIndexes();
      const indexes = await col('scheduled_job_ticks').indexes();
      expect(indexes).toEqual(expect.arrayContaining([expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 })]));
    });
  });

  describe('locks and interrupted runs', () => {
    it('holds a lock of about two minutes, renewed while the job runs', async () => {
      const job = await addJob();
      let release;
      mockDataSource.mockImplementation(() => new Promise((resolve) => { release = () => resolve([]); }));
      const worker = newWorker();
      const running = worker.executeJob({ ...job, lockTtlMs: 60 * MINUTE });
      await until(() => release);
      const lock = await col('scheduled_job_locks').findOne({ _id: String(job._id) });
      expect(lock.lockedUntil - Date.now()).toBeLessThanOrEqual(2 * MINUTE);
      expect(lock.lockedUntil - Date.now()).toBeGreaterThan(MINUTE);
      release();
      await running;
      expect(await col('scheduled_job_locks').findOne({ _id: String(job._id) })).toBeNull();
    });

    it('renews its own lock only', async () => {
      const job = await addJob();
      const lockId = String(job._id);
      await col('scheduled_job_locks').insertOne({ _id: lockId, owner: 'me', lockedUntil: new Date() });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'performance', 'Date', 'setTimeout', 'clearTimeout'] });
      const end = newWorker().holdExecutionLock(db, job, 'me');
      jest.advanceTimersByTime(30_000);
      jest.useRealTimers();
      await until(async () => (await col('scheduled_job_locks').findOne({ _id: lockId })).lockedUntil > new Date(Date.now() + MINUTE));
      end();
    });

    it('marks a run whose process is gone as interrupted, and leaves a live one alone', async () => {
      const [crashed, alive] = [await addJob(), await addJob()];
      const run = (job, correlationId) => ({ integrationId: job._id, orgId: ORG, correlationId, status: 'RUNNING', startedAt: new Date() });
      await col('scheduled_job_logs').insertMany([run(crashed, 'gone'), run(alive, 'live')]);
      await col('execution_logs').insertOne({ traceId: 'gone', direction: 'SCHEDULED', status: 'PENDING', orgId: ORG });
      await col('scheduled_job_locks').insertOne({ _id: String(alive._id), owner: 'live', lockedUntil: new Date(Date.now() + MINUTE) });
      await newWorker().start();
      await until(async () => (await logs(crashed))[0].status === 'INTERRUPTED');
      expect((await logs(crashed))[0].error.message).toMatch(/stopped while this run was in progress/);
      expect((await logs(alive))[0].status).toBe('RUNNING');
      expect(await col('execution_logs').findOne({ traceId: 'gone' })).toMatchObject({ status: 'FAILED', shouldRetry: false });
      expect(await ticks.markInterruptedRuns(db, {}, new Date(Date.now() + 2 * MINUTE))).toBeNull();
      expect((await logs(alive))[0].status).toBe('INTERRUPTED');
    });
  });

  describe('intervals', () => {
    const every10 = { type: 'INTERVAL', intervalMs: 10 * MINUTE };
    // What a worker arms: the time until the next run, without waiting for it.
    const nextRunIn = async (job, options) => {
      const worker = newWorker();
      const armed = [];
      const real = global.setTimeout;
      const spy = jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms, ...rest) => {
        if (ms > MINUTE && ms <= 10 * MINUTE) armed.push(ms);
        return real(fn, ms, ...rest);
      });
      try {
        worker.scheduleJob(job, options);
        await until(() => armed.length > 0);
      } finally {
        spy.mockRestore();
      }
      return armed.at(-1) / MINUTE;
    };

    it('continue from the last start after a restart and after an edit', async () => {
      const job = await addJob({ schedule: every10 });
      await ticks.markTurnedOn(db, String(job._id), new Date(Date.now() - 60 * MINUTE));
      await col('scheduled_job_state').updateOne({ _id: String(job._id) }, { $set: { lastTickAt: new Date(Date.now() - 7 * MINUTE) } });
      expect(await nextRunIn(job, { atStart: true })).toBeCloseTo(3, 1);
      const worker = newWorker();
      worker.scheduleJob(job, { atStart: true });
      worker.scheduleJob({ ...job, name: 'Edited' });
      await settle();
      expect((await state(job)).turnedOnAt.getTime()).toBeLessThan(Date.now() - 59 * MINUTE);
    });

    it('take the last start from the run history the first time', async () => {
      const job = await addJob({ schedule: every10 });
      await col('scheduled_job_logs').insertOne({ integrationId: job._id, trigger: 'SCHEDULE', status: 'SUCCESS', startedAt: new Date(Date.now() - 4 * MINUTE) });
      expect(await nextRunIn(job, { atStart: true })).toBeCloseTo(6, 1);
    });

    it('count from now for a job that was just turned on, however long ago it last ran', async () => {
      const job = await addJob({ schedule: every10, updatedAt: new Date() });
      await col('scheduled_job_logs').insertOne({ integrationId: job._id, trigger: 'SCHEDULE', status: 'SUCCESS', startedAt: new Date(Date.now() - 600 * MINUTE) });
      expect(await nextRunIn(job)).toBeCloseTo(10, 1);
    });

    it('run once when overdue, in one of two processes, and then count from that run', async () => {
      const job = await addJob({ schedule: every10 });
      await ticks.markTurnedOn(db, String(job._id), new Date(Date.now() - 45 * MINUTE));
      for (const worker of [newWorker(), newWorker()]) worker.scheduleJob(job, { atStart: true });
      await until(async () => (await logs(job)).some((run) => run.status === 'SUCCESS'));
      await settle(300);
      expect(await logs(job)).toHaveLength(1);
      expect(Date.now() - (await state(job)).lastTickAt).toBeLessThan(5000);
    });

    it('forget the last run when the job is turned off', async () => {
      const job = await addJob({ schedule: every10 });
      const worker = newWorker();
      worker.scheduleJob(job);
      await until(() => state(job));
      worker.unscheduleJob(String(job._id));
      await until(async () => !(await state(job)));
    });
  });

  describe('cron runs missed while down', () => {
    const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * MINUTE);

    it('are not run, but raise one alert per job naming the time, also with two processes and another restart', async () => {
      const job = await addJob();
      await ticks.markTurnedOn(db, String(job._id), daysAgo(2.5));
      await Promise.all([newWorker().start(), newWorker().start()]);
      await until(() => mockRaise.mock.calls.length > 0);
      await settle(300);
      await newWorker().start();
      await settle(300);
      expect(mockRaise).toHaveBeenCalledTimes(1);
      const [orgId, alert] = mockRaise.mock.calls[0];
      expect(orgId).toBe(ORG);
      expect(alert).toMatchObject({ type: 'SCHEDULED_JOB_MISSED', payload: { jobId: String(job._id), jobName: 'Nightly sync' } });
      expect(alert.payload.missedAt.toISOString()).toMatch(/T06:00:00\.000Z$/);
      expect(alert.subject).toMatch(/did not run at .*06:00 \(UTC\)/);
      expect(alert.payload.missedCount).toBeGreaterThanOrEqual(2);
      expect(await logs(job)).toHaveLength(0);
    });

    it('raise nothing for a job that runs every few minutes after a short restart', async () => {
      const job = await addJob({ schedule: { type: 'CRON', expression: '*/5 * * * *', timezone: 'UTC' } });
      await ticks.markTurnedOn(db, String(job._id), new Date(Date.now() - 20 * MINUTE));
      await newWorker().start();
      await until(async () => (await state(job)).checkedUntil);
      await settle(200);
      expect(mockRaise).not.toHaveBeenCalled();
    });

    it('raise nothing for jobs that were off, new, edited since, or paused on purpose', async () => {
      const off = await addJob({ isActive: false });
      const edited = await addJob({ updatedAt: new Date() });
      const paused = await addJob();
      const unknown = await addJob();
      await ticks.markTurnedOn(db, String(paused._id), daysAgo(3));
      await newWorker().noteSendingPaused();
      for (const job of [off, edited]) await ticks.markTurnedOn(db, String(job._id), daysAgo(3));
      await newWorker().start();
      await until(async () => !(await state(off)) && (await state(unknown)));
      await settle(300);
      expect(mockRaise).not.toHaveBeenCalled();
      expect((await state(paused)).paused).toBeUndefined();
    });
  });

  describe('stop()', () => {
    it('waits for a running job, but not for ever, and starts no new run', async () => {
      const job = await addJob();
      let release;
      mockDataSource.mockImplementation(() => new Promise((resolve) => { release = () => resolve([]); }));
      const worker = newWorker();
      void worker.runTick(job, new Date());
      await until(() => release);
      const startedAt = Date.now();
      await worker.stop({ waitMs: 300 });
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(290);
      expect((await logs(job))[0].status).toBe('RUNNING');

      setTimeout(release, 200);
      await worker.stop({ waitMs: 10_000 });
      expect((await logs(job))[0].status).toBe('SUCCESS');
      await worker.runTick(job, new Date(Date.now() + MINUTE));
      expect(await logs(job)).toHaveLength(1);
    });
  });
});
