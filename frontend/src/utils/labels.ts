const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super admin',
  ADMIN: 'Admin',
  ORG_ADMIN: 'Organization admin',
  ORG_USER: 'Organization user',
  INTEGRATION_EDITOR: 'Integration editor',
  VIEWER: 'Viewer',
  API_KEY: 'API key',
};

/** Features whose page goes by another name than their code. */
const FEATURE_LABELS: Record<string, string> = {
  dashboard: 'Overview',
  logs: 'Deliveries',
  dlq: 'Dead letters',
  event_catalogue: 'Event catalog',
};

const ACRONYMS: Record<string, string> = { api: 'API', sso: 'SSO', url: 'URL', id: 'ID', ui: 'UI', mcp: 'MCP' };

/** A stored code as words: "RATE_LIMITS_EXPORT" or "integration.updated" becomes "Rate limits export", "Integration updated". */
export function codeLabel(code: string): string {
  const words = code
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((word) => ACRONYMS[word] ?? word)
    .join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The name people read for a role code. Custom roles fall back to their code as words. */
export function roleLabel(role: string | null | undefined): string {
  return role ? (ROLE_LABELS[role] ?? codeLabel(role)) : '—';
}

/** The name people read for a permission feature. */
export function featureLabel(feature: string): string {
  return FEATURE_LABELS[feature] ?? codeLabel(feature);
}
