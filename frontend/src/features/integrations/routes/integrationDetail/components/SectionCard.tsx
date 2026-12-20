import type { ReactNode } from 'react';
import { Stack } from '@astryxdesign/core/Stack';
import { Panel } from '../../../../../design-system/primitives';

interface SectionCardProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  children: ReactNode;
  headerExtras?: ReactNode;
  spacing: Record<string, string>;
  token: any;
  muted?: boolean;
}

export const SectionCard = ({
  title,
  description,
  icon,
  children,
  headerExtras,
  muted,
}: SectionCardProps) => {
  return (
    <Panel
      title={
        <Stack direction="horizontal" align="start" gap={2}>
          {icon && <span className="console-text-accent">{icon}</span>}
          <span className="console-type-section console-font-weight-semibold console-text-primary">{title}</span>
        </Stack>
      }
      description={description && <span className="console-type-body console-text-secondary">{description}</span>}
      actions={headerExtras}
      className={muted ? 'integration-section-card--muted' : undefined}
      style={muted ? { opacity: 0.55, pointerEvents: 'none' } : undefined}
    >
      {children}
    </Panel>
  );
};
