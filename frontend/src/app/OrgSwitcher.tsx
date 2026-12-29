import { Select } from '@/components/common/controls';
import { Button } from '@astryxdesign/core/Button';

interface OrgSwitcherProps {
  orgs: Array<{ orgId: number; name?: string | null }>;
  orgId: number;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onChange: (orgId?: number) => void;
  label: string;
  placeholder: string;
  className: string;
}

export const orgLabel = (orgs: OrgSwitcherProps['orgs'], orgId: number, fallback?: string | null) =>
  orgs.find((org) => org.orgId === orgId)?.name || fallback || `organization ${orgId}`;

/** Picks the organization a gateway administrator works in. */
export function OrgSwitcher({ orgs, orgId, isLoading, isError, onRetry, onChange, label, placeholder, className }: OrgSwitcherProps) {
  if (isError && orgs.length === 0) {
    return <Button label="Organizations did not load. Try again" variant="secondary" size="sm" onClick={onRetry} />;
  }
  return (
    <Select
      size="small"
      placeholder={placeholder}
      value={orgId > 0 ? orgId : undefined}
      className={className}
      aria-label={label}
      allowClear
      showSearch
      optionFilterProp="label"
      loading={isLoading}
      notFoundContent="No organization matches"
      options={orgs.map((org) => ({ label: org.name ? `${org.name} · ${org.orgId}` : `Organization ${org.orgId}`, value: org.orgId }))}
      onChange={onChange}
    />
  );
}
