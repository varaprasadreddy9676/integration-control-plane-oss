import type { ReactNode } from 'react';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Stack } from '@astryxdesign/core/Stack';
import { Form, Switch } from '@/components/common/controls';
import { useLocation } from 'react-router-dom';
import { sendLiveTestTo } from '../../../../testing/testLabels';
import type { IntegrationConfig } from '../../../../../mocks/types';
import type { IntegrationDraft } from '../../../../../services/api';
import { PageTemplate } from '../../../../../components/common/PageTemplate';
import { StatusBadge } from '../../../../../components/common/StatusBadge';
import { PauseSwitch } from '../../../components/PauseSwitch';

interface IntegrationPageHeaderProps {
  children?: ReactNode;
  loading?: boolean;
  isCreate: boolean;
  isEditMode: boolean;
  existingIntegration?: IntegrationConfig;
  isMultiAction: boolean;
  deliveryModeValue?: string;
  isActiveValue?: boolean;
  isSaving: boolean;
  spacing: Record<string, string>;
  colors: any;
  onSave: () => void;
  onTest: () => void;
  onTestWithoutSending?: () => void;
  isTestingWithoutSending?: boolean;
  onCancelEdit: () => void;
  onEnterEditMode: () => void;
  onDuplicate: () => void;
  onExport: () => void;
  onImport: () => void;
  onOpenFlowBuilder?: () => void;
  flowBuilderBlocked?: boolean;
  onRevealCredentials?: () => void;
  canRevealCredentials?: boolean;
  onCheckCredential?: () => void;
  isPortalSession?: boolean;
  canEdit?: boolean;
  canExecute?: boolean;
  canExport?: boolean;
  liveRevision?: number;
  draft?: IntegrationDraft | null;
  historyButton?: ReactNode;
  healthSummary?: ReactNode;
  /** Optional extra controls rendered beside History in edit mode or view mode. */
  extraActions?: ReactNode;
}

export const IntegrationPageHeader = ({
  children,
  loading,
  isCreate,
  isEditMode,
  existingIntegration,
  isActiveValue,
  onTest,
  onTestWithoutSending,
  isTestingWithoutSending = false,
  onEnterEditMode,
  onDuplicate,
  onExport,
  onOpenFlowBuilder,
  flowBuilderBlocked = false,
  onRevealCredentials,
  canRevealCredentials = false,
  onCheckCredential,
  isPortalSession = false,
  canEdit = false,
  canExecute = false,
  canExport = false,
  isSaving,
  historyButton,
  healthSummary,
  extraActions,
}: IntegrationPageHeaderProps) => {
  const passedTitle = (useLocation().state as { title?: string } | null)?.title;

  const moreItems: DropdownMenuOption[] = [
    ...(canEdit && !isPortalSession
      ? [
          {
            id: 'duplicate',
            label: 'Duplicate',
            onClick: onDuplicate,
          },
        ]
      : []),
    ...(canExport ? [{
      id: 'export',
      label: 'Export',
      onClick: onExport,
    }] : []),
    ...(canRevealCredentials && onRevealCredentials
      ? [
          {
            id: 'reveal-credentials',
            label: 'Reveal credentials',
            onClick: onRevealCredentials,
          },
        ]
      : []),
    ...(onCheckCredential
      ? [
          {
            id: 'check-credential',
            label: 'Check sign-in (nothing is sent)',
            onClick: onCheckCredential,
          },
        ]
      : []),
    ...(onOpenFlowBuilder
      ? [
          {
            id: 'flow-builder',
            label: flowBuilderBlocked ? 'Open in flow builder (blocked)' : 'Open in flow builder',
            onClick: onOpenFlowBuilder,
          },
        ]
      : []),
    ...(canExecute ? [{
      id: 'live-test',
      label: sendLiveTestTo(existingIntegration?.name),
      isDisabled: isActiveValue === false,
      onClick: onTest,
    }] : []),
  ];

  return (
    <PageTemplate
      className="integration-detail-template configuration-workspace"
      contentClassName="integration-detail-template__content"
      title={
        isCreate ? 'Create integration' : (existingIntegration?.name ?? passedTitle ?? 'Integration configuration')
      }
      morphTitle={!isCreate}
      breadcrumb={[
        { label: 'Outbound integrations', path: '/integrations' },
        { label: isCreate ? 'New' : (existingIntegration?.name ?? 'Details') },
      ]}
      dense
      titleSuffix={
        !loading && !isCreate ? (
          <div className="console-flex-center-gap-2">
            {existingIntegration && (
              <PauseSwitch key={existingIntegration.id} record={existingIntegration} readOnly={!canEdit || isSaving || isEditMode} showState />
            )}
          </div>
        ) : undefined
      }
      summary={loading ? undefined : healthSummary}
      actions={
        loading ? null : !isCreate && !isEditMode ? (
          <section className="integration-page-header-actions" aria-label="Integration actions">
            <Stack direction="horizontal" align="center" gap={2} wrap="wrap">
              {historyButton}
              {canExecute && onTestWithoutSending && (
                <AstryxButton
                  size="sm"
                  variant="secondary"
                  label="Test without sending"
                  isLoading={isTestingWithoutSending}
                  onClick={onTestWithoutSending}
                />
              )}
              {canEdit && (
                <AstryxButton size="sm" variant="primary" label="Edit" onClick={onEnterEditMode} />
              )}
              <DropdownMenu
                button={{
                  size: 'sm',
                  variant: 'ghost',
                  label: 'More',
                  'aria-label': 'More integration actions',
                }}
                alignment="end"
                items={moreItems}
              />
              {extraActions}
            </Stack>
          </section>
        ) : (
          <Stack direction="horizontal" align="center" gap={2} wrap="wrap">
            {historyButton}
            {extraActions}
          </Stack>
        )
      }
    >
      {children}
    </PageTemplate>
  );
};
