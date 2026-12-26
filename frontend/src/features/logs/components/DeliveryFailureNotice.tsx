import { Link } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import type { DeliveryLog } from '../../../mocks/types';
import { describeProblem } from '../utils/deliveryProblem';
import { signInTab } from './DeliveryRecord';

interface DeliveryFailureNoticeProps {
  log: DeliveryLog;
  /** A run of a scheduled script, which is run again from its job instead of being sent again. */
  isJob: boolean;
  mayRetry: boolean;
  /** Why it cannot be sent again from this page, when that is known. */
  retryRefusedBecause: string | null;
  isRetrying: boolean;
  /** Address of the integration (or job), optionally at one of its tabs; null when there is none to open. */
  integrationLink: ((tab?: string) => string) | null;
  onRetry: () => void;
}

const JOB = { kind: 'job', text: 'The scheduled job failed', advice: 'Read the error message below, fix the job, then run it again.' } as const;

/** The first thing on a failed delivery: why it failed, in plain words, and what to do next. */
export const DeliveryFailureNotice = ({ log, isJob, mayRetry, retryRefusedBecause, isRetrying, integrationLink, onRetry }: DeliveryFailureNoticeProps) => {
  const problem = isJob
    ? JOB
    : describeProblem({
        statusCode: log.responseStatus,
        category: log.errorCategory,
        message: log.errorMessage,
        outcomeUnknown: Boolean(log.outcomeUnknown) || log.partnerOutcome === 'unknown',
      });
  // Inbound sign-in is set up elsewhere; the plain link to the integration covers it.
  const isSignIn = problem.kind === 'sign_in' && log.direction !== 'INBOUND';

  return (
    <section aria-label="Why this delivery failed">
      <Stack gap={3}>
        <Banner status="error" title={problem.text} description={retryRefusedBecause ? `${problem.advice} ${retryRefusedBecause}` : problem.advice} />
        <Stack direction="horizontal" gap={4} align="center" wrap="wrap">
          {mayRetry && <Button label="Retry" variant="primary" isLoading={isRetrying} isDisabled={isRetrying} onClick={onRetry} />}
          {integrationLink && isSignIn && <Link to={integrationLink(signInTab(log))}>Check the sign-in details</Link>}
          {integrationLink && <Link to={integrationLink()}>{isJob ? 'Open the scheduled job' : 'Open the integration'}</Link>}
        </Stack>
      </Stack>
    </section>
  );
};
