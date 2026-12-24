import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { StatusBadge } from '../../../../components/common/StatusBadge';

interface SentencePreviewCardProps {
  sentence: string;
  draftStatus?: 'unsaved' | 'saving' | 'saved';
  checkStatus?: 'untested' | 'passed' | 'failed' | 'stale' | 'not_required';
  defaultsNote?: string;
}

const CHECK_COPY: Record<NonNullable<SentencePreviewCardProps['checkStatus']>, { label: string; variant: 'success' | 'error' | 'warning' | 'neutral' }> = {
  passed: { label: 'Check passed', variant: 'success' },
  failed: { label: 'Check failed', variant: 'error' },
  stale: { label: 'Check outdated', variant: 'warning' },
  untested: { label: 'Not simulated yet', variant: 'warning' },
  not_required: { label: 'No test needed', variant: 'neutral' },
};

/**
 * Live plain-language summary card shown beside every creation step (#34).
 */
export function SentencePreviewCard({
  sentence,
  draftStatus = 'unsaved',
  checkStatus = 'untested',
  defaultsNote = 'Created inactive · Safe defaults applied (3 s timeout, 3 retries) · Back never discards your work.',
}: SentencePreviewCardProps) {
  const badge = CHECK_COPY[checkStatus];
  return (
    <aside aria-label="Live summary" className="easy-create__summary">
      <Card padding={4}>
        <VStack gap={3}>
          <Heading level={3} accessibilityLevel={2}>What this will do</Heading>
          <Text>{sentence}</Text>
          <Divider />
          <VStack gap={2}>
            <StatusBadge label={badge.label} variant={badge.variant} size="small" />
            <Text type="supporting" color="secondary">
              {draftStatus === 'saving'
                ? 'Saving draft…'
                : draftStatus === 'saved'
                  ? 'Saved as an inactive server draft.'
                  : 'Work stays here until you save a draft or simulate.'}
            </Text>
            <Text type="supporting" color="secondary">
              {defaultsNote}
            </Text>
          </VStack>
        </VStack>
      </Card>
    </aside>
  );
}
