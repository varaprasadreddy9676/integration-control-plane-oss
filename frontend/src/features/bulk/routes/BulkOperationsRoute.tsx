import { useEffect, useMemo, useRef, useState } from 'react';
import { Typography } from '@/components/common/LegacyTypography';
import { App, Modal, Space, Upload, message as staticMessage } from '@/components/common/controls';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { Text as AstryxText } from '@astryxdesign/core/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TableColumnsType } from '@/components/common/controls';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { StatePanel } from '../../../components/common/StatePanel';
import { ModernTable } from '../../../components/common/ModernTable';
import {
  bulkDeleteIntegrations,
  bulkDisableIntegrations,
  bulkEnableIntegrations,
  downloadIntegrationExport,
  getIntegrations,
  importIntegrations,
  validateBulkImport,
} from '../../../services/api';
import type { IntegrationConfig } from '../../../mocks/types';
import { useTenant } from '../../../app/tenant-context';
import { getAuthUser } from '../../../utils/auth-storage';
import { FEATURES, hasFeatureAccess, OPERATIONS } from '../../../utils/permissions';
import { celebrateActivation } from '../../../design-system/delight';
import { Button } from '../../../components/common/LegacyButton';
import { InlineHint } from '../../../components/common/InlineHint';
import { StatusBadge } from '../../../components/common/StatusBadge';

const { Title, Text } = Typography;
const { Dragger } = Upload;

type BulkOperation = 'delete' | 'activate' | 'deactivate';
type ImportStep = 'upload' | 'preview';

interface ImportData {
  integrations: Partial<IntegrationConfig>[];
  metadata?: Record<string, unknown>;
}

interface ImportFailure {
  name: string;
  reason: string;
}

/** Accept either a bulk export ({ integrations: [...] }), a bare list, or a single integration JSON file. */
export function normalizeImportPayload(raw: unknown): ImportData | null {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw)) {
    return { integrations: raw as Partial<IntegrationConfig>[] };
  }
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.integrations)) {
    return obj as unknown as ImportData;
  }
  if (obj.name || obj.targetUrl || Array.isArray(obj.actions)) {
    return {
      integrations: [obj as Partial<IntegrationConfig>],
      metadata: { source: 'single_integration_file' },
    };
  }
  return obj as unknown as ImportData;
}

const operationLabel: Record<BulkOperation, string> = {
  activate: 'Turn on',
  deactivate: 'Turn off',
  delete: 'Delete',
};

export const BulkOperationsRoute = () => {
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const { orgId } = useTenant();
  const user = getAuthUser();
  const canWrite = hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !user?.isPortalSession;
  const canDelete = hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.DELETE) && !user?.isPortalSession;
  const [selectedIntegrationIds, setSelectedIntegrationIds] = useState<string[]>([]);
  const [selectedOperation, setSelectedOperation] = useState<BulkOperation | null>(null);
  const [activeTab, setActiveTab] = useState<'operations' | 'import'>('operations');
  const [importData, setImportData] = useState<ImportData | null>(null);
  const [importStep, setImportStep] = useState<ImportStep>('upload');
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [importFailures, setImportFailures] = useState<ImportFailure[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const previousOrgId = useRef(orgId);

  useEffect(() => {
    if (previousOrgId.current === orgId) return;
    previousOrgId.current = orgId;
    setSelectedIntegrationIds([]);
    setSelectedOperation(null);
    setImportData(null);
    setImportStep('upload');
    setValidationErrors([]);
    setImportFailures([]);
  }, [orgId]);

  const { data: integrations = [], isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['integrations', 'bulk', orgId],
    queryFn: () => getIntegrations(orgId),
    enabled: orgId > 0,
  });

  const selectedIntegrations = useMemo(
    () => integrations.filter((integration) => selectedIntegrationIds.includes(integration.id)),
    [integrations, selectedIntegrationIds]
  );

  const bulkMutation = useMutation({
    mutationFn: async ({ operation, ids }: { operation: BulkOperation; ids: string[] }) => {
      if (operation === 'delete') return bulkDeleteIntegrations(ids);
      if (operation === 'activate') return bulkEnableIntegrations(ids);
      return bulkDisableIntegrations(ids);
    },
    onSuccess: async (result: { deletedCount?: number; updatedCount?: number; failedIds: string[] }, variables) => {
      const completed = result.deletedCount ?? result.updatedCount ?? 0;
      const failed = result.failedIds?.length ?? 0;
      await queryClient.invalidateQueries({ queryKey: ['integrations'] });
      setSelectedIntegrationIds([]);
      setSelectedOperation(null);

      if (variables.operation === 'activate' && completed > 0) celebrateActivation();
      if (failed > 0) {
        message.warning(
          `${operationLabel[variables.operation]} completed for ${completed}; ${failed} could not be changed.`
        );
      } else {
        message.success(
          `${operationLabel[variables.operation]} completed for ${completed} integration${completed === 1 ? '' : 's'}.`
        );
      }
    },
    onError: (error: Error) => message.error(error.message || 'Bulk operation failed'),
  });

  const executeBulkOperation = async () => {
    if (!selectedOperation || selectedIntegrationIds.length === 0) return;
    await bulkMutation.mutateAsync({ operation: selectedOperation, ids: selectedIntegrationIds });
  };

  const handleFileUpload = async (file: File) => {
    try {
      const parsed = normalizeImportPayload(JSON.parse(await file.text()));
      if (!parsed) {
        setValidationErrors(['The selected file is not a valid integration export.']);
        return false;
      }
      const validation = await validateBulkImport({ importData: parsed });
      if (!validation.valid) {
        setValidationErrors(validation.errors || ['The selected file is not a valid integration export.']);
        return false;
      }

      setValidationErrors([]);
      setImportFailures([]);
      setImportData(parsed);
      setImportStep('preview');
    } catch (error) {
      setValidationErrors([error instanceof Error ? error.message : 'The selected file could not be read.']);
    }
    return false;
  };

  const importMutation = useMutation({
    mutationFn: (data: ImportData) =>
      importIntegrations({
        importData: data,
        options: {
          validateFirst: true,
          continueOnError: true,
          updateExisting: false,
          activateImported: false,
        },
      }),
    onSuccess: async (result) => {
      const successful = result?.results?.successful?.length ?? 0;
      const failedItems: any[] = Array.isArray(result?.results?.failed) ? result.results.failed : [];
      const failures: ImportFailure[] = failedItems.map((item, idx) => ({
        name: item?.name || item?.integration?.name || item?.integrationId || `Row ${(item?.index ?? idx) + 1}`,
        reason: item?.error || 'Could not be imported.',
      }));
      await queryClient.invalidateQueries({ queryKey: ['integrations'] });

      if (failures.length > 0) {
        // Keep the loaded file on screen so staff can see what failed and fix or retry it.
        setImportFailures(failures);
        if (successful > 0) {
          message.warning(
            `Imported ${successful} integration${successful === 1 ? '' : 's'} turned off; ${failures.length} could not be imported.`
          );
        } else {
          message.error(`Could not import ${failures.length} integration${failures.length === 1 ? '' : 's'}. See reasons below.`);
        }
        return;
      }

      setImportFailures([]);
      setImportData(null);
      setImportStep('upload');
      message.success(
        `Imported ${successful} integration${successful === 1 ? '' : 's'} turned off. Review credentials before turning on.`
      );
    },
    onError: (error: Error) => {
      setImportFailures([{ name: 'Import', reason: error.message || 'Import failed.' }]);
      message.error(error.message || 'Import failed');
    },
  });

  const handleExport = async () => {
    if (exportLoading) return;
    setExportLoading(true);
    try {
      await downloadIntegrationExport({
        format: 'json',
        includeInactive: true,
        integrationIds: selectedIntegrationIds.length > 0 ? selectedIntegrationIds : undefined,
      });
      message.success(`Exported ${selectedIntegrationIds.length || integrations.length} integration configurations.`);
    } catch (error) {
      staticMessage.error(error instanceof Error ? error.message : 'Export failed');
    } finally {
      setExportLoading(false);
    }
  };

  const columns: TableColumnsType<IntegrationConfig> = [
    {
      title: 'Integration',
      dataIndex: 'name',
      key: 'name',
      render: (name: string, record) => (
        <Space direction="vertical" size={0}>
          <Text strong>{name}</Text>
          {record.type || record.eventType ? (
            <AstryxText type="code" color="secondary" maxLines={1} hasTruncateTooltip>
              {record.type || record.eventType}
            </AstryxText>
          ) : (
            <Text type="secondary">No event type</Text>
          )}
        </Space>
      ),
    },
    {
      title: 'Target',
      dataIndex: 'targetUrl',
      key: 'targetUrl',
      ellipsis: true,
      render: (targetUrl?: string) =>
        targetUrl ? (
          <AstryxText type="code" maxLines={1} hasTruncateTooltip>
            {targetUrl}
          </AstryxText>
        ) : (
          <Text type="secondary">Not configured</Text>
        ),
    },
    {
      title: 'Method',
      dataIndex: 'httpMethod',
      key: 'httpMethod',
      width: 110,
      render: (method?: string) => (
        <AstryxText type="code" maxLines={1} hasTruncateTooltip>
          {method || 'POST'}
        </AstryxText>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'isActive',
      key: 'isActive',
      width: 120,
      render: (isActive?: boolean) => (
        <StatusBadge
          status={isActive ? 'ACTIVE' : 'INACTIVE'}
          label={isActive ? 'On' : 'Off'}
          variant={isActive ? 'success' : 'neutral'}
        />
      ),
    },
  ];

  return (
    <PageTemplate
      className="bulk-operations-template"
      title="Bulk operations"
      description="Apply controlled changes to multiple outbound integrations or move configurations between environments."
      actions={
        <Space wrap>
          <Button
            icon={<GatewayIcon name="DownloadOutlined" />}
            onClick={handleExport}
            disabled={isLoading || isError}
            loading={exportLoading}
          >
            {selectedIntegrationIds.length > 0 ? 'Export selected' : 'Export all'}
          </Button>
          {canWrite && (
            <Button
              type="primary"
              icon={<GatewayIcon name="UploadOutlined" />}
              onClick={() => setActiveTab('import')}
            >
              Import
            </Button>
          )}
        </Space>
      }
    >
      <div className="ui-extracted-f47c9efba2">
        <TabList
          value={activeTab}
          onChange={(key) => {
            if (key === 'operations' || key === 'import') setActiveTab(key);
          }}
          size="md"
          layout="hug"
          role="tablist"
          aria-label="Bulk operation views"
          hasDivider
          overflow="scroll"
        >
          <Tab value="operations" label="Bulk changes" panelId="bulk-changes-panel" id="bulk-changes-tab" />
          <Tab value="import" label="Import / export" panelId="bulk-import-panel" id="bulk-import-tab" />
        </TabList>

        {activeTab === 'operations' && (
          <section id="bulk-changes-panel" role="tabpanel" aria-labelledby="bulk-changes-tab" tabIndex={0}>
            {isError ? (
              <StatePanel
                glyph="disrupted"
                tone="critical"
                title="Could not load integrations"
                description="Nothing was changed. Check your connection and try again."
                actions={<AstryxButton label="Try again" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
              />
            ) : (
              <Space direction="vertical" size="middle" className="ui-extracted-1538840196">
                <InlineHint>
                  Select outbound integrations, then apply one action. Changes are limited to the active organization.
                </InlineHint>
                {(canWrite || canDelete) && (
                  <Space wrap>
                    {canWrite && (
                      <>
                        <Button
                          icon={<GatewayIcon name="PlayCircleOutlined" />}
                          disabled={selectedIntegrationIds.length === 0}
                          onClick={() => setSelectedOperation('activate')}
                        >
                          Turn on
                        </Button>
                        <Button
                          icon={<GatewayIcon name="PauseCircleOutlined" />}
                          disabled={selectedIntegrationIds.length === 0}
                          onClick={() => setSelectedOperation('deactivate')}
                        >
                          Turn off
                        </Button>
                      </>
                    )}
                    {canDelete && (
                      <Button
                        danger
                        icon={<GatewayIcon name="DeleteOutlined" />}
                        disabled={selectedIntegrationIds.length === 0}
                        onClick={() => setSelectedOperation('delete')}
                      >
                        Delete
                      </Button>
                    )}
                  </Space>
                )}
                <ModernTable
                  columns={columns}
                  dataSource={integrations}
                  rowKey="id"
                  loading={isLoading}
                  rowSelection={{
                    selectedRowKeys: selectedIntegrationIds,
                    onChange: (keys) => setSelectedIntegrationIds(keys.map(String)),
                    preserveSelectedRowKeys: false,
                  }}
                  pagination={{ pageSize: 20, showSizeChanger: true }}
                />
              </Space>
            )}
          </section>
        )}

        {activeTab === 'import' && (
          <section id="bulk-import-panel" role="tabpanel" aria-labelledby="bulk-import-tab" tabIndex={0}>
            <Space direction="vertical" size="large" className="ui-extracted-1538840196">
              {canWrite && importStep === 'upload' && (
                <div>
                  <Title level={4}>Import configurations</Title>
                  <Dragger accept=".json,application/json" beforeUpload={handleFileUpload} showUploadList={false}>
                    <span className="ui-upload-icon">
                      <GatewayIcon name="UploadOutlined" />
                    </span>
                    <span className="ui-upload-text">Select or drop an Integration Gateway JSON export</span>
                    <span className="ui-upload-hint">
                      Accepts bulk exports or a single integration JSON file. Credentials and secrets are never included in exports.
                    </span>
                  </Dragger>
                  {validationErrors.length > 0 && (
                    <Banner
                      status="error"
                      title="The file could not be imported"
                      description={validationErrors.join(' ')}
                      className="console-margin-top-4"
                    />
                  )}
                </div>
              )}

              {canWrite && importStep === 'preview' && importData && (
                <div>
                  <Title level={4}>Review import</Title>
                  <Banner
                    status="warning"
                    title={`${importData.integrations.length} integration${importData.integrations.length === 1 ? '' : 's'} will be created in organization ${orgId}.`}
                    description="Existing integrations are not overwritten. Imported integrations stay turned off until credentials and environment-specific values are reviewed."
                    className="console-margin-bottom-4"
                  />
                  {importFailures.length > 0 && (
                    <Banner
                      status="error"
                      title={`${importFailures.length} integration${importFailures.length === 1 ? '' : 's'} could not be imported`}
                      description={
                        <ul>
                          {importFailures.map((failure, index) => (
                            <li key={`${failure.name}-${index}`}>
                              <strong>{failure.name}:</strong> {failure.reason}
                            </li>
                          ))}
                        </ul>
                      }
                      className="console-margin-bottom-4"
                    />
                  )}
                  <ModernTable
                    columns={columns as TableColumnsType<Partial<IntegrationConfig>>}
                    dataSource={importData.integrations}
                    rowKey={(record, index) => record.id || record.name || String(index)}
                    pagination={{ pageSize: 10 }}
                  />
                  <Space className="console-margin-top-4">
                    <Button
                      type="primary"
                      loading={importMutation.isPending}
                      onClick={() => importMutation.mutate(importData)}
                    >
                      Import configurations
                    </Button>
                    <Button
                      onClick={() => {
                        setImportStep('upload');
                        setImportData(null);
                        setImportFailures([]);
                      }}
                    >
                      Choose another file
                    </Button>
                  </Space>
                </div>
              )}

              {!canWrite && (
                <Banner
                  status="info"
                  title="Read-only access"
                  description="You can export configurations, but you do not have permission to import them."
                />
              )}

              <div>
                <Title level={4}>Export configurations</Title>
                <Text type="secondary">
                  Export the selected integrations, or all outbound integrations when no rows are selected.
                </Text>
                <div className="console-margin-top-3">
                  <Button
                    icon={<GatewayIcon name="DownloadOutlined" />}
                    onClick={handleExport}
                    disabled={isLoading}
                    loading={exportLoading}
                  >
                    {selectedIntegrationIds.length > 0 ? 'Export selected' : 'Export all'}
                  </Button>
                </div>
              </div>
            </Space>
          </section>
        )}
      </div>

      <Modal
        title={
          selectedOperation ? `${operationLabel[selectedOperation]} selected integrations?` : 'Confirm bulk action'
        }
        open={selectedOperation !== null}
        onOk={executeBulkOperation}
        onCancel={() => setSelectedOperation(null)}
        confirmLoading={bulkMutation.isPending}
        okText={selectedOperation ? operationLabel[selectedOperation] : 'Confirm'}
        okButtonProps={{ danger: selectedOperation === 'delete' }}
      >
        <Space direction="vertical" size="middle" className="console-width-full">
          <Text>
            {`This action affects ${selectedIntegrationIds.length} integration${selectedIntegrationIds.length === 1 ? '' : 's'} in organization ${orgId}.`}
          </Text>
          {selectedIntegrations.length > 0 && (
            <Text type="secondary">{selectedIntegrations.map((integration) => integration.name).join(', ')}</Text>
          )}
          {selectedOperation === 'delete' && (
            <Banner
              status="error"
              title="Deletion cannot be undone"
              description="Future deliveries stop immediately. Past deliveries are kept."
            />
          )}
        </Space>
      </Modal>
    </PageTemplate>
  );
};
