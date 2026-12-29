import { Banner } from '@astryxdesign/core/Banner';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Text } from '@astryxdesign/core/Text';
import { Link } from 'react-router-dom';
import type { ReplayEligibility } from '../utils/replayEligibility';
import { formatDateTime } from '../../../utils/format';
import { showsChange, verdictTitle } from '../utils/replayEligibility';

const when = (value: string | null | undefined) => (value ? formatDateTime(value) : 'Not recorded');

/** The verdict in words, with what changed when the destination moved. */
export const ReplayVerdict = ({
  eligibility,
  loading,
  failed,
  confirmed,
  onConfirmChange,
  checkLink,
}: {
  eligibility?: ReplayEligibility;
  loading?: boolean;
  failed?: boolean;
  confirmed: boolean;
  onConfirmChange: (next: boolean) => void;
  /** Where "Check status, then replay" is for this delivery, when it is not on this screen. */
  checkLink?: string;
}) => {
  if (loading) return <Text role="status">Checking whether this can be sent again…</Text>;
  if (failed || !eligibility) {
    return <Banner status="error" title="Could not check whether this can be sent again" description="Nothing was sent. Try again." />;
  }
  const status = eligibility.verdict === 'safe' ? 'success' : eligibility.verdict === 'check_first' ? 'warning' : 'error';
  return (
    <div aria-label="Replay verdict">
      <Banner
        status={status}
        title={verdictTitle(eligibility.verdict)}
        description={eligibility.reasons.length > 0 ? eligibility.reasons.join('. ') : undefined}
      />
      {eligibility.requires.includes('partner_check') && (
        <Text role="status">
          The partner may already have this message, so it must be checked first.{' '}
          {checkLink
            ? <><Link to={checkLink}>Open it in the delivery list</Link> and choose “Check status, then replay”.</>
            : 'Use “Check status, then replay” on the delivery.'}
        </Text>
      )}
      {showsChange(eligibility) && eligibility.original && eligibility.current && (
        <div role="group" aria-label="What changed">
          <Text type="supporting">Original</Text>
          <Text>{`${eligibility.original.target || 'Unknown target'} · revision ${when(eligibility.original.revision)}`}</Text>
          <Text type="supporting">Current</Text>
          <Text>{`${eligibility.current.target || 'Unknown target'} · revision ${when(eligibility.current.revision)}`}</Text>
          <CheckboxInput
            label="Send to the current destination"
            value={confirmed}
            onChange={(next: boolean) => onConfirmChange(next)}
          />
        </div>
      )}
    </div>
  );
};
