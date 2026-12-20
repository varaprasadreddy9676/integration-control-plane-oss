import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Icon as GatewayIcon } from '../../../../../components/common/Icon';
import { FormActions } from '../../../components/common';
import { spacingToNumber, cssVar } from '../../../../../design-system/utils';
import { useIsMobile } from '../../../../../hooks/use-mobile';

interface FormActionFooterProps {
  visible: boolean;
  isCreate: boolean;
  isSaving: boolean;
  isActiveValue?: boolean;
  canTest: boolean;
  canSave: boolean;
  onSave: () => void;
  onTest: () => void;
  onCancel: () => void;
  saveText: string;
  testText: string;
  testDisabledTooltip: string;
  testEnabledTooltip: string;
  spacing: Record<string, string>;
  // Activate action
  onActivate?: () => void;
  showActivate?: boolean;
}

export const FormActionFooter = ({
  visible,
  isCreate,
  isSaving,
  isActiveValue,
  canTest,
  canSave,
  onSave,
  onTest,
  onCancel,
  saveText,
  testText,
  testDisabledTooltip,
  testEnabledTooltip,
  spacing,
  onActivate,
  showActivate = false,
}: FormActionFooterProps) => {
  const isMobile = useIsMobile();
  if (!visible) return null;
  const colors = cssVar.legacy;

  return (
    <div
      className="configuration-action-bar configuration-action-bar--outbound"
      style={{
        position: 'sticky',
        bottom: 0,
        zIndex: 10,
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        alignItems: 'center',
        gap: spacingToNumber(spacing[2]),
        padding: `${spacing[3]} 0`,
        borderTop: `1px solid ${cssVar.border.default}`,
        background: cssVar.bg.base,
        boxShadow: 'none',
      }}
    >
      <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
        <FormActions
          mode={isCreate ? 'create' : 'edit'}
          isSaving={isSaving}
          isActive={isActiveValue}
          canTest={canTest}
          canSave={canSave}
          onSave={onSave}
          onTest={onTest}
          onCancel={onCancel}
          saveText={saveText}
          testText={isMobile ? 'Test' : testText}
          testDisabledTooltip={testDisabledTooltip}
          testEnabledTooltip={testEnabledTooltip}
          spacing={spacing}
          colors={colors}
          size="middle"
        />
        {showActivate && onActivate && (
          <Tooltip
            content={
              canSave ? 'Save and activate this integration immediately' : 'Complete required fields before activating'
            }
          >
            <span>
              <Button
                label={isCreate ? 'Create & Activate' : 'Activate'}
                variant="primary"
                icon={<GatewayIcon name="ThunderboltOutlined" aria-hidden="true" />}
                onClick={onActivate}
                isLoading={isSaving}
                isDisabled={isSaving || !canSave}
              />
            </span>
          </Tooltip>
        )}
      </Stack>
    </div>
  );
};
