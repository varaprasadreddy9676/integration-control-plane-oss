import { Selector } from '@astryxdesign/core/Selector';
import { useQuery } from '@tanstack/react-query';
import { listAdminOrgSummaries } from '../../../services/api';

/** Every organization by name, for the admin screens. */
export function useOrganizations(enabled = true) {
  const { data = [], isError } = useQuery({
    queryKey: ['adminOrgsSummary'],
    queryFn: listAdminOrgSummaries,
    enabled,
    staleTime: 30 * 1000,
  });
  const nameOf = (orgId?: number | null) => {
    if (!orgId) return '—';
    return data.find((org) => org.orgId === orgId)?.name || `Organization ${orgId}`;
  };
  return { organizations: data, isError, nameOf };
}

interface OrganizationSelectorProps {
  value: number | null;
  onChange: (orgId: number | null) => void;
  placeholder?: string;
  error?: string;
}

/** Choose an organization by name; the number stays visible for telling two alike apart. */
export function OrganizationSelector({ value, onChange, placeholder = 'Any organization', error }: OrganizationSelectorProps) {
  const { organizations, isError, nameOf } = useOrganizations();
  const options = organizations.map((org) => ({ value: String(org.orgId), label: `${nameOf(org.orgId)} (${org.orgId})` }));
  // Keep the current choice readable while the list loads, or when that organization is gone.
  if (value && !options.some((option) => option.value === String(value))) options.unshift({ value: String(value), label: `Organization ${value}` });
  const message = error ?? (isError ? 'Could not load the organizations. Refresh the page to try again.' : undefined);
  return (
    <Selector
      label="Organization"
      placeholder={placeholder}
      hasSearch
      hasClear
      value={value ? String(value) : null}
      options={options}
      status={message ? { type: 'error', message } : undefined}
      onChange={(next) => onChange(next ? Number(next) : null)}
    />
  );
}
