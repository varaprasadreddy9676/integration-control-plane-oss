import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Icon as GatewayIcon } from '../../../../../components/common/Icon';
import { cssVar } from '../../../../../design-system/utils';
import type { DeliveryLayout } from '../utils/deliveryLayout';

const HINT = 'Keep extra delivery actions in the familiar sections or open them together in one view.';

/** Which way to edit what happens around a delivery: the familiar tabs, or steps in one diagram. */
export const DeliveryLayoutSwitch = ({
  value,
  onChange,
}: {
  value: DeliveryLayout;
  onChange: (value: DeliveryLayout) => void;
}) => (
  <div className="configuration-view-control">
    <Stack direction="horizontal" align="center" gap={1}>
      <Text weight="semibold">Layout</Text>
      <Tooltip content={HINT}>
        <span tabIndex={0} role="img" aria-label={HINT}>
          <GatewayIcon size="xsm" name="InfoCircleOutlined" style={{ color: cssVar.text.secondary }} />
        </span>
      </Tooltip>
    </Stack>
    <SegmentedControl
      label="Layout"
      size="sm"
      value={value}
      onChange={(next) => onChange(next === 'steps' ? 'steps' : 'classic')}
    >
      <SegmentedControlItem value="classic" label="Classic" />
      <SegmentedControlItem value="steps" label="Extra actions" />
    </SegmentedControl>
  </div>
);
