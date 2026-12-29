import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { ConfigSection } from '../../../../../components/common/ConfigSection';
import { Icon as GatewayIcon } from '../../../../../components/common/Icon';
import type { DeliveryPanelProps } from './DeliveryPanel.types';
import { StatusBadge } from '../../../../../components/common/StatusBadge';

/**
 * Read-only view of Retries/Timeout and Rate Limiting settings — shown
 * when viewing an integration without Edit mode active. Mirrors what the
 * form would submit, but as plain values instead of disabled inputs, so
 * "you're looking at data" is unambiguous rather than "this control isn't
 * responding."
 */
export const DeliveryReliabilitySummary = ({
  uiConfig,
  spacing,
  form,
}: Pick<DeliveryPanelProps, 'uiConfig' | 'spacing' | 'form'>) => {
  // Reliability's edit-mode Form.Items aren't mounted while this read-only
  // summary is showing, so Form.useWatch has nothing to subscribe to and
  // silently returns undefined. getFieldValue reads directly from the form
  // store regardless of whether the field has ever been mounted.
  const timeoutMs = form?.getFieldValue('timeoutMs') ?? uiConfig?.validationRules?.timeout?.default ?? 30000;
  const retryCount = form?.getFieldValue('retryCount') ?? uiConfig?.validationRules?.retry?.default ?? 3;
  const rateLimitEnabled = form?.getFieldValue(['rateLimits', 'enabled']);
  const maxRequests = form?.getFieldValue(['rateLimits', 'maxRequests']);
  const windowSeconds = form?.getFieldValue(['rateLimits', 'windowSeconds']);

  return (
    <Stack direction="vertical" gap={4} width="100%">
      <ConfigSection icon={<GatewayIcon name="ClockCircleOutlined" />} title="Retries and timeout">
        <Stack direction="vertical" gap={2} width="100%">
          <div className="console-flex-gap-2">
            <Text color="secondary" className="console-label-min-width">
              Request Timeout:
            </Text>
            <Text weight="semibold">{(timeoutMs / 1000).toLocaleString()} seconds</Text>
          </div>
          <div className="console-flex-gap-2">
            <Text color="secondary" className="console-label-min-width">
              Retry Attempts:
            </Text>
            <Text weight="semibold">{retryCount}</Text>
          </div>
        </Stack>
      </ConfigSection>

      <ConfigSection icon={<GatewayIcon name="ThunderboltOutlined" />} title="Rate limiting">
        <Stack direction="vertical" gap={2} width="100%">
          <div className="console-flex-gap-2">
            <Text color="secondary" className="console-label-min-width">
              Status:
            </Text>
            <StatusBadge
              label={rateLimitEnabled ? 'Enabled' : 'Disabled'}
              variant={rateLimitEnabled ? 'success' : 'neutral'}
            />
          </div>
          {rateLimitEnabled && (
            <>
              <div className="console-flex-gap-2">
                <Text color="secondary" className="console-label-min-width">
                  Max Requests:
                </Text>
                <Text weight="semibold">{maxRequests || 100}</Text>
              </div>
              <div className="console-flex-gap-2">
                <Text color="secondary" className="console-label-min-width">
                  Window (seconds):
                </Text>
                <Text weight="semibold">{windowSeconds || 60}</Text>
              </div>
            </>
          )}
        </Stack>
      </ConfigSection>
    </Stack>
  );
};
