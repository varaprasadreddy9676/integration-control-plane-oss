import { Stack } from '@astryxdesign/core/Stack';
import type { ReactNode } from 'react';
import type { IntegrationSectionItem } from './IntegrationSections';
import { FormActionFooter } from './FormActionFooter';
import { IntegrationSections } from './IntegrationSections';
import { RuleStatusBar } from './RuleStatusBar';

interface IntegrationFormBodyProps {
  isCreate: boolean;
  isEditMode: boolean;
  isMultiAction: boolean;
  isSaving: boolean;
  isTesting?: boolean;
  isActiveValue?: boolean;
  canTest: boolean;
  canSave: boolean;
  spacing: Record<string, string>;
  token: any;
  colors: any;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  activePanels: string[];
  onPanelsChange: (keys: string[]) => void;
  onSave: () => void;
  onTest: () => void;
  onCancel: () => void;
  saveText: string;
  testText: string;
  formAlerts: ReactNode;
  sectionItems: IntegrationSectionItem[];

  // RuleStatusBar props
  missingRequiredCount?: number;
  validationErrors?: string[];
  // Activate action (shown in footer)
  onActivate?: () => void;
}

export const IntegrationFormBody = ({
  isCreate,
  isEditMode,
  isMultiAction,
  isSaving,
  isTesting = false,
  isActiveValue,
  canTest,
  canSave,
  spacing,
  token,
  colors,
  onExpandAll,
  onCollapseAll,
  activePanels,
  onPanelsChange,
  onSave,
  onTest,
  onCancel,
  saveText,
  testText,
  formAlerts,
  sectionItems,
  missingRequiredCount = 0,
  validationErrors = [],
  onActivate,
}: IntegrationFormBodyProps) => {
  // Show status bar in create mode (progress toward a not-yet-existing integration is
  // new information) or in edit mode only while there's something to flag — an already-valid,
  // unchanged integration duplicates the Active/status chips already shown in the page header.
  const hasIssues = missingRequiredCount > 0 || validationErrors.length > 0;
  const showStatusBar = isCreate || (isEditMode && hasIssues);
  const isValid = canSave && missingRequiredCount === 0 && validationErrors.length === 0;

  // Only show activate button when editing an inactive integration.
  // Create flow uses the review drawer to choose draft vs activate.
  const shouldShowActivate = !isCreate && !isActiveValue;

  return (
    <Stack direction="vertical" gap={3} width="100%">
      {formAlerts}

      {/* Status Bar - Sticky status indicator only (no action buttons) */}
      {showStatusBar && (
        <RuleStatusBar
          isCreate={isCreate}
          isActive={isActiveValue}
          isDraft={!isActiveValue}
          missingRequiredCount={missingRequiredCount}
          validationErrors={validationErrors}
          isValid={isValid}
        />
      )}

      <IntegrationSections activePanels={activePanels} onChange={onPanelsChange} items={sectionItems} />

      <FormActionFooter
        visible={isCreate || isEditMode}
        isCreate={isCreate}
        isSaving={isSaving}
        isTesting={isTesting}
        isActiveValue={isActiveValue}
        canTest={canTest}
        canSave={canSave}
        onSave={onSave}
        onTest={onTest}
        onCancel={onCancel}
        saveText={saveText}
        testText={testText}
        testDisabledTooltip="Fix validation errors before testing"
        testEnabledTooltip="Test this integration without sending a real message"
        spacing={spacing}
        onActivate={shouldShowActivate ? onActivate : undefined}
        showActivate={shouldShowActivate}
      />
    </Stack>
  );
};
