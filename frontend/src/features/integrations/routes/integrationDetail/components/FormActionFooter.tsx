import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { spacingToNumber, cssVar } from '../../../../../design-system/utils';

interface FormActionFooterProps {
  visible: boolean;
  isCreate: boolean;
  isSaving: boolean;
  isTesting?: boolean;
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
  onActivate?: () => void;
  showActivate?: boolean;
}

/**
 * Sticky edit-mode action bar: Cancel, Test without sending, Save (#82 item 6).
 */
export const FormActionFooter = ({
  visible,
  isCreate,
  isSaving,
  isTesting = false,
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
  if (!visible) return null;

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
        <Button label="Cancel" variant="ghost" onClick={onCancel} isDisabled={isSaving} />
        {canTest && (
          <Tooltip content={canSave ? testEnabledTooltip : testDisabledTooltip}>
            <span>
              <Button
                label={testText}
                variant="secondary"
                onClick={onTest}
                isLoading={isTesting}
                isDisabled={isTesting || isSaving || !canSave}
              />
            </span>
          </Tooltip>
        )}
        <Button
          label={saveText}
          variant="primary"
          onClick={onSave}
          isLoading={isSaving}
          isDisabled={isSaving || !canSave}
        />
        {showActivate && onActivate && (
          <Tooltip
            content={
              canSave ? 'Save and activate this integration immediately' : 'Complete required fields before activating'
            }
          >
            <span>
              <Button
                label={isCreate ? 'Create and activate' : 'Activate'}
                variant="secondary"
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
