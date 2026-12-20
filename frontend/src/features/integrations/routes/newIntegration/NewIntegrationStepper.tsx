import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';

export interface StepDefinition {
  title: string;
  description: string;
}

interface NewIntegrationStepperProps {
  steps: StepDefinition[];
  currentStep: number;
  onJumpToStep: (index: number) => void;
}

/**
 * Accessible "Step X of Y" header with direct jump buttons so experts can move
 * freely while Back remains safe (#34).
 */
export function NewIntegrationStepper({ steps, currentStep, onJumpToStep }: NewIntegrationStepperProps) {
  const active = steps[currentStep];
  return (
    <VStack gap={2}>
      <Text type="label" color="accent">
        {`STEP ${currentStep + 1} OF ${steps.length}`}
      </Text>
      {active && <Text color="secondary">{active.description}</Text>}
      <nav aria-label="Setup steps">
        <HStack gap={2} wrap="wrap">
          {steps.map((step, index) => (
            <Button
              key={step.title}
              size="sm"
              label={`${index + 1}. ${step.title}`}
              variant={index === currentStep ? 'primary' : 'secondary'}
              aria-current={index === currentStep ? 'step' : undefined}
              onClick={() => onJumpToStep(index)}
            />
          ))}
        </HStack>
      </nav>
    </VStack>
  );
}
