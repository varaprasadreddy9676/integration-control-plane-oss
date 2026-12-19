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
  const groups = [];
  const global = role === 'SUPER_ADMIN';
  const admin = global || role === 'ADMIN';
  const scoped = hasOrg || !global;
  const allowed = (view: string) => !portal || !views.length || views.includes(view);
  const settings = [];

  if (scoped) {
    if (allowed('dashboard')) {
      groups.push({ label: 'Overview', items: [page('/dashboard', 'Dashboard', 'RadarChartOutlined')] });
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
    const deliveries = allowed('logs') ? [page('/logs', 'Logs', 'HistoryOutlined', 'Delivery Logs', 'Monitor')] : [];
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
        page('/settings/event-source', 'Connections', 'CloudServerOutlined', 'Event Source'),
        page('/settings/sender-profiles', 'Senders', 'TeamOutlined'),
        page('/settings/providers', 'Providers', 'AppstoreOutlined'),
        page('/settings/appearance', 'Appearance', 'BgColorsOutlined'),
        page('/help', 'Documentation', 'BookOutlined'),
      );
    }
  }
  if (portal) return groups;
  if (admin) {
    settings.push(
      { ...page('/admin/users', 'Team', 'TeamOutlined', 'User Management', 'Administration'), section: 'Administration' },
      page('/admin/orgs', 'Organizations', 'ApartmentOutlined', 'Org Directory', 'Administration'),
      page('/admin/roles', 'Roles', 'SafetyOutlined', 'Role Management', 'Administration'),
      page('/admin/rate-limits', 'Rate limits', 'LineChartOutlined', 'Administration'),
      page('/admin/audit-logs', 'Audit logs', 'AuditOutlined', 'Administration'),
    );
  }
  if (admin || role === 'ORG_ADMIN') {
    const section = admin ? 'Administration' : 'Team';
    settings.push(
      { ...page('/admin/api-keys', 'API keys', 'KeyOutlined', section), section: admin ? undefined : 'Team' },
      page('/admin/user-activity', 'User activity', 'BarChartOutlined', section),
      page('/admin/storage', 'Storage and usage', 'PieChartOutlined', 'Storage & Usage', section),
      page('/admin/permissions', 'My permissions', 'IdcardOutlined', section),
      { ...page('/admin/system-status', 'System diagnostics', 'CloudServerOutlined', 'System Status', section), section: 'System' },
    );
  }
  if (global) {
    settings.push(
      page('/system-logs', 'System logs', 'CodeOutlined', 'Monitor'),
      page('/admin/components', 'Components', 'CloudServerOutlined', 'Instance'),
      page('/admin/instance', 'Instance settings', 'SettingOutlined'),
    );
  }
  if (settings.length) groups.push({ label: 'Settings', items: settings });
  return groups;
}
