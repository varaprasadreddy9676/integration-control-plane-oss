const { createDlqBacklogWatcher } = require('../../src/services/dlq-backlog-health');
const { createDeliveryFailureHealthWatcher } = require('../../src/services/delivery-failure-health');
const { createEventSourceHealthWatcher } = require('../../src/services/event-source-health');
const { MemoryMonitor } = require('../../src/services/memory-monitor');
const { startDashboardAnalyticsRollupWorker } = require('../../src/services/dashboard-analytics-rollups');
const { createMemoryEpisodes } = require('./helpers/memory-episodes');

describe('computed views use on-demand reads instead of fixed cadence', () => {
  let originalSetInterval;
  let intervalSpy;
  beforeEach(() => {
    originalSetInterval = global.setInterval;
    intervalSpy = jest.fn();
    global.setInterval = intervalSpy;
  });
  afterEach(() => {
    if (originalSetInterval === undefined) delete global.setInterval;
    else global.setInterval = originalSetInterval;
  });

  it('checks DLQ backlog when requested and creates no interval', async () => {
    const countBacklogByOrg = jest.fn(async () => new Map());
    const watcher = createDlqBacklogWatcher({ countBacklogByOrg, lastAlertType: async () => null, episodes: createMemoryEpisodes(), raise: jest.fn(), log: jest.fn() });
    await watcher.check();
    expect(countBacklogByOrg).toHaveBeenCalledTimes(1);
    expect(intervalSpy).not.toHaveBeenCalled();
  });

  it('checks delivery failure health when requested and creates no interval', async () => {
    const listCandidates = jest.fn(async () => []);
    const watcher = createDeliveryFailureHealthWatcher({ listCandidates, episodes: createMemoryEpisodes(), recordAlert: jest.fn(), log: jest.fn() });
    await watcher.check();
    expect(listCandidates).toHaveBeenCalledTimes(1);
    expect(intervalSpy).not.toHaveBeenCalled();
  });

  it('checks event source health when requested and creates no interval', async () => {
    const getStatus = jest.fn(async () => ({ adapters: [], desiredConfigs: [] }));
    const watcher = createEventSourceHealthWatcher({ getStatus, recordAlert: jest.fn(), log: jest.fn() });
    await watcher.start();
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(intervalSpy).not.toHaveBeenCalled();
  });

  it('samples memory on demand without a monitor interval', () => {
    const monitor = new MemoryMonitor();
    monitor.start();
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(monitor.getMemoryStats().heapUsedMB).toBeGreaterThanOrEqual(0);
    monitor.stop();
  });

  it('does not schedule dashboard rollup intervals', () => {
    const previous = process.env.DASHBOARD_ANALYTICS_ROLLUPS_ENABLED;
    process.env.DASHBOARD_ANALYTICS_ROLLUPS_ENABLED = 'false';
    try {
      startDashboardAnalyticsRollupWorker({});
      expect(intervalSpy).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DASHBOARD_ANALYTICS_ROLLUPS_ENABLED;
      else process.env.DASHBOARD_ANALYTICS_ROLLUPS_ENABLED = previous;
    }
  });
});
