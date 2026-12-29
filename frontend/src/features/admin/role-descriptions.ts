/** The built-in roles, strongest first, and what each is for. The Roles page and My permissions both read this. */
export const BUILT_IN_ROLES: { role: string; description: string }[] = [
  { role: 'SUPER_ADMIN', description: 'Everything, in every organization, including the settings of this gateway and other super admins.' },
  { role: 'ADMIN', description: 'Runs every organization, its users and its integrations. Cannot manage super admins or the settings only super admins see.' },
  { role: 'ORG_ADMIN', description: 'Runs one organization: its integrations, users, alerts and API keys.' },
  { role: 'INTEGRATION_EDITOR', description: 'Creates, changes and tests integrations in one organization. Cannot manage users.' },
  { role: 'VIEWER', description: 'Sees the integrations and deliveries of one organization. Cannot change anything.' },
  { role: 'ORG_USER', description: 'Sees the dashboard, integrations and logs of one organization. Cannot change anything.' },
  { role: 'API_KEY', description: 'For systems, not people. Runs the integrations of one organization.' },
];
