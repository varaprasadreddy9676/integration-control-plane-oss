const { WATCHED_COLLECTIONS, viewForCollection } = require('../../src/services/realtime-change-publisher');

describe('realtime collection routing', () => {
  it('assigns every watched Mongo collection to a client view', () => {
    for (const collection of WATCHED_COLLECTIONS) {
      expect(viewForCollection(collection)).not.toBe('all');
    }
  });

  it.each([
    ['integration_configs', 'integrations'], ['event_source_configs', 'integrations'],
    ['failed_deliveries', 'dlq'], ['scheduled_job_logs', 'scheduled-jobs'],
    ['alert_center_logs', 'alerts'], ['lookups', 'lookups'], ['integration_templates', 'templates'],
    ['event_types', 'event-catalog'], ['user_activities', 'user-activity'], ['audit_logs', 'audit'],
    ['ui_config', 'settings'], ['error_logs', 'system-logs'],
    ['dashboard_analytics_rollups', 'dashboard'], ['dashboard_analytics_rollup_meta', 'dashboard'],
    ['delivery_failure_health', 'dlq'], ['dlq_backlog_health', 'dlq'], ['sender_profiles', 'settings'],
    ['log_export_jobs', 'logs'], ['event_audit_export_jobs', 'audit'],
    ['alert_center_export_jobs', 'alerts'], ['system_log_export_jobs', 'system-logs'],
    ['admin_audit_export_jobs', 'audit'], ['ops_recovery_jobs', 'logs'],
  ])('routes %s to %s', (collection, view) => {
    expect(WATCHED_COLLECTIONS.has(collection)).toBe(true);
    expect(viewForCollection(collection)).toBe(view);
  });
});
