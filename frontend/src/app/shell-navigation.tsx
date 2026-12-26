import type { ReactNode } from 'react';
import { Icon, type IconName } from '../components/common/Icon';

function page(key: string, label: string, icon: IconName, ...aliases: string[]) {
  return { key, label, icon: <Icon name={icon} aria-hidden="true" />, aliases };
}

interface ShellAccess {
  role?: string;
  hasOrg: boolean;
  portal: boolean;
  views: string[];
  flows: boolean;
}

export function shellNavigation({ role, hasOrg, portal, views, flows }: ShellAccess) {
  const groups: Array<{ label: string; icon?: ReactNode; items: Array<ReturnType<typeof page> & { section?: string }> }> = [];
  const global = role === 'SUPER_ADMIN';
  const admin = global || role === 'ADMIN';
  const scoped = hasOrg || !global;
  const allowed = (view: string) => !portal || !views.length || views.includes(view);
  const settings = [];
  const administration = [];
  const system = [];

  if (scoped) {
    if (allowed('dashboard')) {
      groups.push({ label: 'Overview', items: [page('/dashboard', 'Overview', 'RadarChartOutlined', 'Dashboard')] });
    }
    groups.push({
      label: 'Integrations',
      items: portal ? [page('/integrations', 'All integrations', 'ApiOutlined')] : [
        page('/integrations?tab=outbound', 'Outbound', 'ApiOutlined', 'All Integrations'),
        page('/integrations?tab=inbound', 'Inbound', 'CloudServerOutlined', 'Inbound integrations'),
        ...(flows ? [page('/flow-builder', 'Flows', 'BlockOutlined', 'Flow Builder')] : []),
        { ...page('/events/catalog', 'Events', 'DeploymentUnitOutlined', 'Event Catalog', 'Resources'), section: 'Resources' },
        page('/templates', 'Templates', 'AppstoreOutlined', 'Resources'),
        page('/examples', 'Examples', 'ExperimentOutlined', 'Resources'),
        page('/lookups', 'Lookups', 'DatabaseOutlined', 'Lookup Tables', 'Resources'),
      ],
    });
    const deliveries = allowed('logs') ? [page('/logs', 'All deliveries', 'HistoryOutlined', 'Logs', 'Delivery Logs', 'Monitor')] : [];
    if (!portal) {
      deliveries.push(
        page('/events', 'Event audit', 'FileTextOutlined', 'Monitor'),
        page('/scheduled', 'Delayed', 'CalendarOutlined', 'Delayed Deliveries', 'Monitor'),
        page('/dlq', 'Dead letters', 'WarningOutlined', 'Dead Letter Queue', 'Monitor'),
        page('/alert-center', 'Alerts', 'BellOutlined', 'Alert Center', 'Monitor'),
        page('/bulk', 'Bulk operations', 'ThunderboltOutlined', 'Monitor'),
      );
    }
    if (deliveries.length) groups.push({ label: 'Deliveries', items: deliveries });
    if (!portal) {
      groups.push({ label: 'Scheduled jobs', items: [
        page('/scheduled-jobs', 'Jobs', 'ClockCircleOutlined'),
        page('/logs?triggerType=SCHEDULED', 'Runs', 'HistoryOutlined'),
        page('/logs?triggerType=SCHEDULED&status=FAILED', 'Failures', 'WarningOutlined'),
      ] });
      settings.push(
        page('/settings', 'Organization', 'SettingOutlined'),
        page('/settings/event-source', 'Event source', 'CloudServerOutlined', 'Connections'),
        page('/settings/sender-profiles', 'Sender profiles', 'TeamOutlined'),
        page('/settings/providers', 'Providers', 'AppstoreOutlined'),
        page('/settings/appearance', 'Appearance', 'BgColorsOutlined'),
        page('/help', 'Documentation', 'BookOutlined'),
      );
    }
  }
  if (portal) return groups;
  if (admin) {
    administration.push(
      page('/admin/users', 'Team', 'TeamOutlined', 'User Management'),
      page('/admin/orgs', 'Organizations', 'ApartmentOutlined', 'Org Directory'),
      page('/admin/roles', 'Roles', 'SafetyOutlined', 'Role Management'),
      page('/admin/rate-limits', 'Rate limits', 'LineChartOutlined'),
      page('/admin/audit-logs', 'Audit logs', 'AuditOutlined'),
    );
  }
  if (admin || role === 'ORG_ADMIN') {
    administration.push(
      page('/admin/api-keys', 'API keys', 'KeyOutlined'),
      page('/admin/user-activity', 'User activity', 'BarChartOutlined'),
      page('/admin/storage', 'Storage and usage', 'PieChartOutlined', 'Storage & Usage'),
      page('/admin/permissions', 'My permissions', 'IdcardOutlined'),
    );
  }
  // Each of these repeats the check its page makes.
  if (global) {
    system.push(
      page('/settings/sending', 'Sending', 'SendOutlined', 'Pause sending', 'Resume sending'),
      page('/settings/health-check', 'Health check', 'CheckCircleOutlined'),
      page('/settings/updates', 'Updates', 'ReloadOutlined', 'Restart the gateway'),
      page('/settings/backups', 'Backups', 'SaveOutlined', 'Restore'),
    );
  }
  const diagnostics = page('/admin/system-status', 'System diagnostics', 'DashboardOutlined', 'System Status');
  if (admin) system.push(diagnostics);
  // An organization admin has only this one system page, so it sits with their other admin pages.
  else if (role === 'ORG_ADMIN') administration.push(diagnostics);
  if (admin && hasOrg) system.push(page('/settings/mysql-pool', 'MySQL shared pool', 'DatabaseOutlined'));
  if (global) {
    system.push(
      page('/system-logs', 'System logs', 'CodeOutlined', 'Monitor'),
      page('/admin/components', 'Components', 'CloudServerOutlined', 'Instance'),
      page('/admin/instance', 'Instance settings', 'SettingOutlined'),
    );
  }
  if (settings.length) groups.push({ label: 'Settings', items: settings });
  if (administration.length) groups.push({ label: 'Administration', items: administration });
  if (system.length) groups.push({ label: 'System', icon: <Icon name="CloudServerOutlined" aria-hidden="true" />, items: system });
  return groups;
}
