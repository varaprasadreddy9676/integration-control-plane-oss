import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { StatusBadge } from '../../components/common/StatusBadge';
import type { EditorStep, StepResultSource } from './editorModels';

interface EditorStepListProps {
  ariaLabel: string;
  steps: EditorStep[];
  selectedStepId?: string | null;
  onStepAction: (stepId: string) => void;
}

const SOURCE_BADGE: Record<StepResultSource, { label: string; variant: 'success' | 'info' | 'neutral' }> = {
  live: { label: 'Live', variant: 'success' },
  simulation: { label: 'Simulation', variant: 'info' },
  history: { label: 'History', variant: 'neutral' },
  none: { label: 'Not run', variant: 'neutral' },
};

const BOUNDARY_LABEL = {
  caller: 'Caller boundary',
  gateway: 'Gateway',
  partner: 'Partner boundary',
} as const;

/**
 * Shared numbered pipeline step list for Outbound, Inbound, and Scheduled editors (#35).
 * Displays: name, one-line value, result source (live/simulation/history), elapsed,
 * one action. Destination policies (timing, retry, rate limit) render on the destination
 * step rather than as steps that did not run.
 */
export function EditorStepList({ ariaLabel, steps, selectedStepId, onStepAction }: EditorStepListProps) {
  return (
    <section
      aria-label={ariaLabel}
      style={{
        border: '1px solid var(--color-border-default, #E2E6EC)',
        borderRadius: 6,
        background: 'var(--color-bg-surface, #FFFFFF)',
        marginBottom: 'var(--spacing-4)',
      }}
    >
      {steps.map((step, index) => {
        const badge = SOURCE_BADGE[step.resultSource];
        const isSelected = selectedStepId === step.id;
        return (
          <div
            key={step.id}
            style={{
              padding: 'var(--spacing-3) var(--spacing-4)',
              borderTop: index === 0 ? 'none' : '1px solid var(--color-border-default, #E2E6EC)',
              background: isSelected ? 'var(--color-bg-selected, #EAF0FF)' : undefined,
            }}
          >
            <Stack direction="horizontal" justify="between" align="center" gap={3} wrap="wrap">
              <Stack direction="vertical" gap={1} style={{ flex: '1 1 280px', minWidth: 0 }}>
                <Stack direction="horizontal" align="center" gap={2} wrap="wrap">
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    {index + 1}.
                  </Text>
                  <Text weight="semibold">{step.name}</Text>
                  {step.trustBoundary && (
                    <Badge label={BOUNDARY_LABEL[step.trustBoundary]} variant="neutral" />
                  )}
                  <StatusBadge label={badge.label} variant={badge.variant} size="small" showIcon={false} />
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    {step.elapsedMs == null ? 'Not recorded' : `${step.elapsedMs} ms`}
                  </Text>
                </Stack>
                <Text type="supporting" color="secondary">
                  {step.value}
                </Text>
                {step.policies && step.policies.length > 0 && (
                  <Stack direction="horizontal" align="center" gap={1} wrap="wrap">
                    <Text type="supporting" color="secondary">
                      Destination policies:
                    </Text>
                    {step.policies.map((policy) => (
                      <Badge key={policy} label={policy} variant="neutral" />
                    ))}
                  </Stack>
                )}
                {step.destinations && step.destinations.length > 1 && (
                  <Stack direction="horizontal" align="center" gap={2} wrap="wrap">
                    {step.destinations.map((dest) => (
                      <StatusBadge
                        key={dest.id}
                        label={`${dest.name} (${dest.id}): ${dest.status}`}
                        variant={dest.tone}
                        size="small"
                        showIcon={false}
                      />
                    ))}
                  </Stack>
                )}
              </Stack>
              <Button
                size="sm"
                variant="secondary"
                label={step.actionLabel}
                onClick={() => onStepAction(step.id)}
              />
            </Stack>
          </div>
        );
      })}
    </section>
  );
}
