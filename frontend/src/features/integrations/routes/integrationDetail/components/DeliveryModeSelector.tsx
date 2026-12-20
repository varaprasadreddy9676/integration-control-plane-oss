import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Icon as GatewayIcon } from '../../../../../components/common/Icon';
import { cssVar } from '../../../../../design-system/utils';

interface DeliveryModeSelectorProps {
  value: 'single' | 'multi';
  onChange: (value: 'single' | 'multi') => void;
}

export const DeliveryModeSelector = ({ value, onChange }: DeliveryModeSelectorProps) => (
  <div className="configuration-view-control">
    <Stack direction="horizontal" align="center" gap={1}>
      <Text weight="semibold">Delivery mode</Text>
      <Tooltip content="Choose one destination or send the event to several destinations.">
        <span tabIndex={0} role="img" aria-label="Choose one destination or send the event to several destinations.">
          <GatewayIcon size="xsm" name="InfoCircleOutlined" style={{ color: cssVar.text.secondary }} />
        </span>
      </Tooltip>
    </Stack>
    <SegmentedControl
      label="Delivery mode"
      size="sm"
      value={value}
      onChange={(next) => onChange(next === 'multi' ? 'multi' : 'single')}
    >
      <SegmentedControlItem value="single" label="Send to one place" />
      <SegmentedControlItem value="multi" label="Send to several places" />
    </SegmentedControl>
  </div>
);
