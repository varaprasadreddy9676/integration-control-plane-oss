import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useQuery } from '@tanstack/react-query';
import { LoadingState } from '../../components/common/ConsoleStates';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable, type RowTableColumn } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { TitledCard } from '../../components/common/TitledCard';
import { getRoles, type RoleConfig } from '../../services/api';
import { codeLabel, featureLabel, roleLabel } from '../../utils/labels';
import { FEATURES, getRoleFeatures } from '../../utils/permissions';
import { BUILT_IN_ROLES } from './role-descriptions';

const builtIn = new Set(BUILT_IN_ROLES.map(({ role }) => role));
// Keys are listed on their own page; the table compares what people can do.
const PEOPLE_ROLES = BUILT_IN_ROLES.filter(({ role }) => role !== 'API_KEY');

const matrixColumns: RowTableColumn<string>[] = [
  { key: 'feature', header: 'Area', width: '10rem', render: (feature) => <Text weight="semibold">{featureLabel(feature)}</Text> },
  ...PEOPLE_ROLES.map(({ role }) => ({
    key: role,
    header: roleLabel(role),
    width: '9rem',
    render: (feature: string) => {
      const operations = (getRoleFeatures(role) as Record<string, string[]>)[feature] ?? [];
      return operations.length ? <Text>{operations.map((operation) => codeLabel(operation)).join(', ')}</Text> : <Text color="secondary">No access</Text>;
    },
  })),
];

/**
 * Read-only on purpose. The gateway checks the built-in roles only (backend/src/rbac/permissions.js); roles
 * saved through /admin/roles are not enforced by any route, so editing them here would promise what never happens.
 */
export const RoleManagementRoute = () => {
  const { data: stored = [], isLoading, isError, isFetching, refetch } = useQuery({ queryKey: ['roles'], queryFn: getRoles });
  const unused = stored.filter((role) => role.isCustom);

  return (
    <PageTemplate title="Roles" description="What each role can see and do. You give someone a role on the Users page.">
      <Stack gap={4}>
        <Banner
          status="info"
          title="Roles are built in and cannot be changed here"
          description="Each person has one of the roles below. To change what someone can do, give them a different role on the Users page."
        />

        <TitledCard title="Built-in roles">
          {BUILT_IN_ROLES.map(({ role, description }) => (
            <Stack key={role} gap={0}>
              <Text weight="semibold">{roleLabel(role)}</Text>
              <Text color="secondary">{description}</Text>
            </Stack>
          ))}
        </TitledCard>

        <TitledCard title="What each role can do">
          <RowTable<string> label="What each role can do" rows={Object.values(FEATURES)} rowKey={(feature) => feature} columns={matrixColumns} />
        </TitledCard>

        {isLoading ? (
          <LoadingState />
        ) : isError ? (
          <StatePanel
            glyph="disrupted"
            tone="critical"
            size="compact"
            title="Could not check for custom roles"
            description="The built-in roles above are correct. Custom roles saved earlier could not be listed."
            actions={<Button label="Try again" variant="secondary" size="sm" isLoading={isFetching} onClick={() => void refetch()} />}
          />
        ) : unused.length > 0 ? (
          <TitledCard title="Saved custom roles that are not used">
            <Banner
              status="warning"
              title="The gateway does not apply these"
              description="They were saved earlier, but only the built-in roles decide what a person can do. Someone who has only a custom role gets no access: give them a built-in role on the Users page."
            />
            {unused.map((role: RoleConfig) => (
              <Stack key={role.role} gap={0}>
                <Text weight="semibold">{builtIn.has(role.role) ? `${roleLabel(role.role)}: saved changes` : role.name || role.role}</Text>
                <Text color="secondary">{builtIn.has(role.role) ? 'The built-in rules above still apply.' : role.description}</Text>
              </Stack>
            ))}
          </TitledCard>
        ) : null}
      </Stack>
    </PageTemplate>
  );
};
