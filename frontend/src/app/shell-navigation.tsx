import type { ReactNode } from 'react';
import { Icon, type IconName } from '../components/common/Icon';
import { canOpenPage } from '../utils/permissions';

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
  const people = [];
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
        page('/settings', 'Organization and alerts', 'SettingOutlined', 'Organization settings'),
        page('/settings/event-source', 'Event source', 'CloudServerOutlined', 'Connections'),
      );
      if (role !== 'ORG_USER') settings.push(page('/settings/sender-profiles', 'Email senders', 'MailOutlined', 'Sender profiles'));
      settings.push(page('/settings/providers', 'Integration providers', 'AppstoreOutlined', 'Providers'));
    }
  }
  if (portal) return groups;
  // The role checks below repeat the check each page and its server route make.
  const anyAdmin = admin || role === 'ORG_ADMIN';
  if (anyAdmin) settings.push(page('/admin/api-keys', 'API keys', 'KeyOutlined'));
  settings.push(page('/settings/appearance', 'Appearance', 'BgColorsOutlined'));
  if (admin) {
    people.push(
      page('/admin/users', 'Users', 'TeamOutlined', 'Team', 'User Management'),
      page('/admin/orgs', 'Organizations', 'ApartmentOutlined', 'Organization directory', 'Org Directory'),
      page('/admin/roles', 'Roles', 'SafetyOutlined', 'Role Management'),
      page('/admin/rate-limits', 'Rate limits', 'LineChartOutlined'),
    );
  }
  if (anyAdmin) {
    people.push(
      page('/admin/audit-logs', 'Audit log', 'AuditOutlined', 'Audit logs'),
      page('/admin/user-activity', 'User activity', 'BarChartOutlined'),
    );
    system.push(page('/admin/system-status', 'System status', 'DashboardOutlined', 'System diagnostics'));
  }
  if (global) {
    system.push(
      page('/settings/health-check', 'Health check', 'CheckCircleOutlined'),
      page('/settings/sending', 'Pause sending', 'SendOutlined', 'Sending', 'Resume sending'),
    );
  }
  if (admin) system.push(page('/system-logs', 'System logs', 'CodeOutlined', 'Monitor'));
  if (global) {
    system.push(
      page('/settings/updates', 'Updates and restart', 'ReloadOutlined', 'Updates', 'Restart the gateway'),
      page('/settings/backups', 'Backups', 'SaveOutlined', 'Restore'),
    );
  }
  if (anyAdmin) system.push(page('/admin/storage', 'Storage and usage', 'PieChartOutlined'));
  if (global) system.push(page('/admin/instance', 'Server settings', 'SettingOutlined', 'Instance settings'));
  if (admin) system.push(page('/settings/mysql-pool', 'Shared MySQL connection', 'DatabaseOutlined', 'MySQL shared pool'));
  if (global) system.push(page('/admin/components', 'Services', 'CloudServerOutlined', 'Components', 'Instance'));
  groups.push({ label: 'Settings', items: settings });
  if (people.length) groups.push({ label: 'People and access', items: people });
  if (system.length) groups.push({ label: 'System', icon: <Icon name="CloudServerOutlined" aria-hidden="true" />, items: system });
  groups.push({ label: 'Lookup guide', items: [page('/help', 'Lookup guide', 'BookOutlined')] });
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => canOpenPage(role, item.key)) }))
    .filter((group) => group.items.length > 0);
}
