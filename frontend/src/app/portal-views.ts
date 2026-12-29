const DEFAULT_VIEWS = ['dashboard', 'logs'];

/**
 * The views a portal visitor can really use. The dashboard is left out: its figures cover the whole
 * organization, so the server keeps them from portal sessions.
 */
export const portalViews = (allowed?: string[] | null): string[] =>
  (allowed?.length ? allowed : DEFAULT_VIEWS).filter((view) => view !== 'dashboard');

/** The first page a portal visitor can use, or null when their profile has none. */
export const portalHome = (allowed?: string[] | null): string | null => {
  const views = portalViews(allowed);
  if (views.includes('logs')) return '/logs';
  return views.includes('system_status') ? '/status/system' : null;
};
