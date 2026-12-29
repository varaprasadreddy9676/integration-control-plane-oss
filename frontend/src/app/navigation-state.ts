// Pages that belong to the user or the whole gateway, not to one organization.
const GLOBAL_PAGES = ['/settings/appearance', '/settings/backups', '/settings/updates', '/settings/sending', '/settings/health-check', '/settings/mysql-pool', '/system-logs', '/help', '/status/system'];

export const isGlobalPage = (pathname: string) =>
  GLOBAL_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`));

export interface NavigationItem {
  key: string;
}

export interface NavigationGroup {
  items: NavigationItem[];
}

export function getActiveNavigationKey(pathname: string, groups: NavigationGroup[], search = ''): string | undefined {
  const params = new URLSearchParams(search);
  const inbound = /^\/inbound-integrations(\/|$)/.test(pathname);
  const path = inbound || pathname.startsWith('/versions/') ? '/integrations' : pathname;
  if (path === '/integrations' || path.startsWith('/integrations/')) {
    const tab = params.get('tab');
    params.set('tab', inbound || ['inbound', 'api', 'api-integrations'].includes(tab ?? '') ? 'inbound' : 'outbound');
  }
  return groups.flatMap(group => group.items)
    .filter(({ key }) => {
      const [base, query] = key.split('?');
      if (path !== base && !path.startsWith(base + '/')) return false;
      return Array.from(new URLSearchParams(query)).every(([name, value]) => params.get(name) === value);
    })
    .sort((left, right) => right.key.length - left.key.length)[0]?.key;
}
