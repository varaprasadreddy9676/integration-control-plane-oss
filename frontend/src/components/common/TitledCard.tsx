import { Card } from '@astryxdesign/core/Card';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { ReactNode } from 'react';

/** A card with a heading and stacked content. Replaces the Ant Design Card title/extra pattern. */
export function TitledCard({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Card padding={4}>
      <Stack gap={3}>
        <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
          <Text weight="semibold">{title}</Text>
          {actions}
        </Stack>
        {children}
      </Stack>
    </Card>
  );
}
