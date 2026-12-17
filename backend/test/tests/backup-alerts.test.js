'use strict';

const { createFakeDb } = require('../support/fake-mongo-db');

jest.mock('../../src/logger', () => ({ log: jest.fn() }));

const { createBackupAlerter } = require('../../src/services/backups/alerts');
const { resolveInstanceAlertOrg } = require('../../src/services/instance-alert-org');

let db;
let raise;
const alerter = (extra = {}) => createBackupAlerter({ getDb: () => db, raise, resolveOrg: async () => 33, now: () => new Date('2026-12-18T02:40:00Z'), ...extra });
const failed = { _id: 'run-1', status: 'failed', error: 'Cannot write to /backups: EACCES', items: [] };
const warning = { _id: 'run-2', status: 'warning', items: [{ kind: 'state', name: 'state-1', check: { ok: false, message: 'integrations: saved 3, restored 2' } }, { kind: 'slice', name: 'slice-1', check: { ok: true, message: 'ok' } }] };
const ok = { _id: 'run-3', status: 'ok', items: [] };

beforeEach(() => { db = createFakeDb(); raise = jest.fn(async () => {}); });

describe('backup alerts', () => {
  it('raises a failure alert for a failed scheduled backup, with the reason in plain words', async () => {
    await alerter().notify(failed, 'schedule');
    expect(raise).toHaveBeenCalledTimes(1);
    const [orgId, alert] = raise.mock.calls[0];
    expect(orgId).toBe(33);
    expect(alert).toMatchObject({ type: 'BACKUP_FAILED', status: 'FAILED' });
    expect(alert.subject).toMatch(/backup failed/i);
    expect(alert.errorMessage).toMatch(/Cannot write to \/backups: EACCES/);
    expect(alert.payload.runId).toBe('run-1');
  });

  it('raises a warning when a copy was saved but did not restore to the same numbers, naming the piece', async () => {
    await alerter().notify(warning, 'schedule');
    const [, alert] = raise.mock.calls[0];
    expect(alert.type).toBe('BACKUP_FAILED');
    expect(alert.subject).toMatch(/could not be proven|did not check out|check/i);
    expect(alert.errorMessage).toMatch(/state-1/);
    expect(alert.errorMessage).toMatch(/integrations: saved 3, restored 2/);
    expect(alert.errorMessage).not.toMatch(/slice-1/);
  });

  it('does not alert for a failed manual run (the person who started it sees the result)', async () => {
    await alerter().notify(failed, 'manual');
    expect(raise).not.toHaveBeenCalled();
  });

  it('does not alert for a skipped run or a good run when nothing is open', async () => {
    await alerter().notify({ status: 'skipped' }, 'schedule');
    await alerter().notify(ok, 'schedule');
    expect(raise).not.toHaveBeenCalled();
  });

  it('sends one all-clear when backups work again, and only once', async () => {
    const a = alerter();
    await a.notify(failed, 'schedule');
    await a.notify(ok, 'schedule');
    await a.notify(ok, 'schedule');
    expect(raise.mock.calls.map((c) => c[1].type)).toEqual(['BACKUP_FAILED', 'BACKUP_RECOVERED']);
    expect(raise.mock.calls[1][1]).toMatchObject({ status: 'RESOLVED' });
  });

  it('a good manual run also clears an open problem', async () => {
    const a = alerter();
    await a.notify(failed, 'schedule');
    await a.notify(ok, 'manual');
    expect(raise.mock.calls.map((c) => c[1].type)).toEqual(['BACKUP_FAILED', 'BACKUP_RECOVERED']);
  });

  it('remembers an open problem across a restart (it is stored, not kept in memory)', async () => {
    await alerter().notify(failed, 'schedule');
    await alerter().notify(ok, 'schedule'); // a new alerter, same database
    expect(raise.mock.calls.map((c) => c[1].type)).toEqual(['BACKUP_FAILED', 'BACKUP_RECOVERED']);
  });

  it('alerts again on every failed night, so a long outage is not forgotten', async () => {
    const a = alerter();
    await a.notify(failed, 'schedule');
    await a.notify({ ...failed, _id: 'run-9' }, 'schedule');
    expect(raise).toHaveBeenCalledTimes(2);
  });

  it('does nothing, and does not throw, when there is no organization to alert', async () => {
    await expect(alerter({ resolveOrg: async () => null }).notify(failed, 'schedule')).resolves.toBeUndefined();
    expect(raise).not.toHaveBeenCalled();
  });

  it('never throws even when raising the alert fails', async () => {
    raise = jest.fn(async () => { throw new Error('alert center down'); });
    await expect(alerter().notify(failed, 'schedule')).resolves.toBeUndefined();
  });
});

describe('which organization receives instance alerts', () => {
  const dbWith = (orgs) => ({ collection: () => ({ find: () => ({ sort: () => ({ limit: () => ({ next: async () => (orgs.length ? { orgId: Math.min(...orgs) } : null) }) }) }) }) });

  it('uses the saved setting first, then MAIL_VIA_INTEGRATION_ORG_ID, then the lowest organization', async () => {
    expect(await resolveInstanceAlertOrg({ db: dbWith([5, 9]), setting: 9, env: { MAIL_VIA_INTEGRATION_ORG_ID: '33' } })).toBe(9);
    expect(await resolveInstanceAlertOrg({ db: dbWith([5, 9]), setting: null, env: { MAIL_VIA_INTEGRATION_ORG_ID: '33' } })).toBe(33);
    expect(await resolveInstanceAlertOrg({ db: dbWith([5, 9]), setting: null, env: {} })).toBe(5);
    expect(await resolveInstanceAlertOrg({ db: dbWith([]), setting: null, env: {} })).toBeNull();
  });

  it('ignores a setting or variable that is not a positive whole number', async () => {
    expect(await resolveInstanceAlertOrg({ db: dbWith([5]), setting: 0, env: { MAIL_VIA_INTEGRATION_ORG_ID: 'abc' } })).toBe(5);
  });
});
