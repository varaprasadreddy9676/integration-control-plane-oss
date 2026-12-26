import { Banner } from '@astryxdesign/core/Banner';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useAuth } from '../../app/auth-context';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatusBadge } from '../../components/common/StatusBadge';
import { RowTable, type RowTableColumn } from '../../components/common/RowTable';
import { TitledCard } from '../../components/common/TitledCard';
import { usePermissions } from '../../hooks/usePermissions';
import { FEATURES, OPERATIONS } from '../../utils/permissions';
import { featureLabel, roleLabel } from '../../utils/labels';

type Operation = 'read' | 'write' | 'delete' | 'execute' | 'configure' | 'export';

interface PermissionRow {
  feature: string;
  read: boolean;
  write: boolean;
  delete: boolean;
  execute: boolean;
  configure: boolean;
  export: boolean;
}

const OPERATION_COLUMNS: { key: Operation; header: string; op: string }[] = [
  { key: 'read', header: 'Read', op: OPERATIONS.READ },
  { key: 'write', header: 'Write', op: OPERATIONS.WRITE },
  { key: 'delete', header: 'Delete', op: OPERATIONS.DELETE },
  { key: 'execute', header: 'Execute', op: OPERATIONS.EXECUTE },
  { key: 'configure', header: 'Configure', op: OPERATIONS.CONFIGURE },
  { key: 'export', header: 'Export', op: OPERATIONS.EXPORT },
];

const hasAny = (row: PermissionRow) => OPERATION_COLUMNS.some(({ key }) => row[key]);

const ROLES: [string, string][] = [
  ['SUPER_ADMIN', 'Global access'],
  ['ADMIN', 'Manages every organization'],
  ['ORG_ADMIN', 'Manages one organization'],
  ['INTEGRATION_EDITOR', 'Can edit integrations'],
  ['VIEWER', 'Read-only access'],
  ['ORG_USER', 'Basic user'],
];

const OPERATION_HELP: [string, string][] = [
  ['Read', 'View and list items'],
  ['Write', 'Create and edit items'],
  ['Delete', 'Remove items'],
  ['Execute', 'Run operations (test, retry, and so on)'],
  ['Configure', 'Change settings and configuration'],
  ['Export', 'Export data to files'],
];

export const PermissionsDemoRoute = () => {
  const { user } = useAuth();
  const { can } = usePermissions();

  const matrix: PermissionRow[] = Object.keys(FEATURES).map((featureKey) => {
    const feature = FEATURES[featureKey as keyof typeof FEATURES];
    const row: PermissionRow = { feature, read: false, write: false, delete: false, execute: false, configure: false, export: false };
    for (const { key, op } of OPERATION_COLUMNS) row[key] = can(feature, op as never);
    return row;
  });

  const columns: RowTableColumn<PermissionRow>[] = [
    {
      key: 'feature',
      header: 'Feature',
      width: 'minmax(0, 2fr)',
      render: (row) => (
        <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
          <Text weight="semibold">{featureLabel(row.feature)}</Text>
          {!hasAny(row) && <Text type="supporting" color="secondary">No access</Text>}
        </Stack>
      ),
    },
    ...OPERATION_COLUMNS.map(({ key, header }) => ({
      key,
      header,
      width: '5.5rem',
      // Words, not colour or an icon alone, so the matrix reads the same for everyone.
      render: (row: PermissionRow) => (row[key] ? <StatusBadge label="Allowed" variant="success" size="small" showIcon={false} /> : <Text color="secondary">Not allowed</Text>),
    })),
  ];

  return (
    <PageTemplate title="My permissions" description="What your role lets you see and do.">
      <Stack gap={4}>
        <TitledCard title="Your account">
          <Grid columns={{ minWidth: 220, max: 2 }} gap={3} width="100%">
            <Stack gap={0}>
              <Text type="supporting" color="secondary">Email</Text>
              <Text>{user?.email}</Text>
            </Stack>
            <Stack gap={0}>
              <Text type="supporting" color="secondary">User ID</Text>
              <Text>{user?.id}</Text>
            </Stack>
            <Stack gap={0}>
              <Text type="supporting" color="secondary">Role</Text>
              <Text weight="semibold">{roleLabel(user?.role)}</Text>
            </Stack>
            <Stack gap={0}>
              <Text type="supporting" color="secondary">Organization ID</Text>
              {user?.orgId ? <Text>{user.orgId}</Text> : <Text color="secondary">Global access</Text>}
            </Stack>
          </Grid>
          {user?.impersonated && <Banner status="warning" title={`You are being impersonated by: ${user.impersonatedBy}`} />}
        </TitledCard>

        <TitledCard
          title="Permission matrix"
          actions={
            <Text type="supporting" color="secondary">
              {user?.role === 'SUPER_ADMIN' ? 'Full access to all features' : `${matrix.filter(hasAny).length} / ${matrix.length} features accessible`}
            </Text>
          }
        >
          <RowTable<PermissionRow> label="Permission matrix" rows={matrix} rowKey={(row) => row.feature} columns={columns} />
        </TitledCard>

        <TitledCard title="About role-based access">
          <Stack gap={3}>
            <Stack gap={1}>
              <Heading level={5} accessibilityLevel={2}>Feature-based permissions</Heading>
              <Text>
                Each feature has standard operations (read, write, delete, execute, configure, export), and roles are mapped to these features.
              </Text>
            </Stack>
            <Stack gap={1}>
              <Heading level={5} accessibilityLevel={2}>Available roles</Heading>
              {ROLES.map(([name, meaning]) => (
                <Text key={name}>{`${roleLabel(name)}: ${meaning}`}</Text>
              ))}
            </Stack>
            <Stack gap={1}>
              <Heading level={5} accessibilityLevel={2}>Standard operations</Heading>
              {OPERATION_HELP.map(([name, meaning]) => (
                <Stack key={name} direction="horizontal" gap={1}>
                  <Text weight="semibold">{`${name}:`}</Text>
                  <Text>{meaning}</Text>
                </Stack>
              ))}
            </Stack>
          </Stack>
        </TitledCard>
      </Stack>
    </PageTemplate>
  );
};
