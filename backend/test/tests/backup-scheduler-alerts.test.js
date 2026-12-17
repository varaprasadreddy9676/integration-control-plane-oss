'use strict';

jest.mock('../../src/logger', () => ({ log: jest.fn() }));
jest.mock('../../src/services/due-timer', () => ({ createDueTimer: () => ({ arm: async () => {}, stop: () => {} }) }));
jest.mock('../../src/services/backups/destinations', () => ({ createDestination: () => ({}), destinationTypes: ['local'] }));
jest.mock('../../src/services/backups/settings', () => ({
  load: async () => ({ destination: { type: 'local', path: '/b' }, logRetentionDays: null }),
  nextRunAt: () => null,
}));
const mockRun = jest.fn();
jest.mock('../../src/services/backups/runner', () => ({ createRunner: () => ({ run: (...args) => mockRun(...args) }) }));

const { createBackupScheduler } = require('../../src/services/backups/scheduler');

const db = { databaseName: 'x', client: { db: () => ({}) } };

describe('backup scheduler tells the alerter how each run ended', () => {
  beforeEach(() => mockRun.mockReset());

  it('passes a finished run and how it started', async () => {
    mockRun.mockResolvedValue({ status: 'failed', error: 'disk full' });
    const onFinished = jest.fn(async () => {});
    const scheduler = createBackupScheduler({ getDb: () => db, onFinished });
    await scheduler.start({ trigger: 'schedule' }).done;
    expect(onFinished).toHaveBeenCalledWith({ status: 'failed', error: 'disk full' }, 'schedule');
  });

  it('passes a run that could not even start as a failed run', async () => {
    mockRun.mockRejectedValue(new Error('cannot reach the database'));
    const onFinished = jest.fn(async () => {});
    const scheduler = createBackupScheduler({ getDb: () => db, onFinished });
    await scheduler.start({ trigger: 'schedule' }).done;
    expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', error: 'cannot reach the database' }), 'schedule');
  });

  it('a failing alerter never breaks the backup', async () => {
    mockRun.mockResolvedValue({ status: 'ok' });
    const scheduler = createBackupScheduler({ getDb: () => db, onFinished: async () => { throw new Error('alert down'); } });
    const result = await scheduler.start({ trigger: 'manual' }).done;
    expect(result.status).toBe('ok');
  });

  it('works without an alerter', async () => {
    mockRun.mockResolvedValue({ status: 'ok' });
    const result = await createBackupScheduler({ getDb: () => db }).start({ trigger: 'manual' }).done;
    expect(result.status).toBe('ok');
  });
});
