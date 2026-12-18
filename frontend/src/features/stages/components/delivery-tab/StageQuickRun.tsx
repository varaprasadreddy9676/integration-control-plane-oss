import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { App, Popover } from '@/components/common/LegacyAntdControls';
import { Button } from '../../../../components/common/LegacyButton';
import { StatePanel } from '../../../../components/common/StatePanel';
import { StatusBadge } from '../../../../components/common/StatusBadge';
import { testDelivery } from '../../../../services/stages-api';
import type { StageConfig, StageRun } from '../../../../services/stages-api';
import { buildCurl } from '../../../../utils/curl';
import { copyTextToClipboard } from '../../../../utils/clipboard';
import { TEST_LABELS, destinationsLine, omittedLine, resultHeader, targetLine } from '../../../testing/testLabels';
import './stage-quick-run.css';

const TONE: Record<string, 'success' | 'error' | 'warning' | 'neutral'> = {
  OK: 'success',
  SUCCESS: 'success',
  ACCEPTED: 'success',
  FAILED: 'error',
  SKIPPED: 'neutral',
  PENDING: 'warning',
};

const toneOf = (status?: string | null) => TONE[String(status || '').toUpperCase()] || 'neutral';

const durationText = (ms?: number | null) => (ms === null || ms === undefined ? null : `${ms} ms`);

const CallBlock = ({ call }: { call: StageRun['calls'][number] }) => {
  const { message } = App.useApp();
  const curl = buildCurl({
    method: call.method,
    url: call.url,
    headers: call.requestHeaders,
    body: call.requestBody,
  });
  return (
    <div className="sqr-call">
      <div className="sqr-call__head">
        <span className="sqr-mono">
          {call.method} {call.url}
        </span>
        <span className="sqr-muted">{call.statusCode ?? 'no answer'}</span>
        {curl && (
          <Button
            size="small"
            type="text"
            onClick={async () => {
              const copied = await copyTextToClipboard(curl);
              if (copied) message.success('cURL copied');
              else message.error('Could not copy');
            }}
          >
            cURL
          </Button>
        )}
      </div>
      {curl && <pre className="sqr-code">{curl}</pre>}
      {call.responseBody !== undefined && call.responseBody !== null && (
        <pre className="sqr-code">
          {typeof call.responseBody === 'string' ? call.responseBody : JSON.stringify(call.responseBody, null, 2)}
        </pre>
      )}
      {call.error && (
        <p className="sqr-error">
          {call.error.code ? `${call.error.code}: ` : ''}
          {call.error.message}
        </p>
      )}
    </div>
  );
};

const RunResult = ({ run }: { run: StageRun }) => (
  <div className="sqr-result">
    <div className="sqr-result__head">
      <span className={`sqr-dot sqr-dot--${toneOf(run.status)}`} />
      <span className="sqr-mono">{run.status || run.outcome}</span>
      {durationText(run.durationMs) && <span className="sqr-muted">{durationText(run.durationMs)}</span>}
    </div>
    {run.error && (
      <p className="sqr-error">
        {run.errorCode ? `${run.errorCode}: ` : ''}
        {run.error}
      </p>
    )}
    {run.reason && <p className="sqr-muted">{run.reason}</p>}
    {run.calls.map((call) => (
      <CallBlock key={call.id} call={call} />
    ))}
    {run.logs.length > 0 && (
      <div>
        <div className="sqr-label">Script logs</div>
        <ul className="sqr-logs">
          {run.logs.map((line, index) => (
            <li key={`${line.at}-${index}`} data-level={line.level}>
              {line.message}
            </li>
          ))}
        </ul>
      </div>
    )}
    {run.result !== undefined && run.result !== null && (
      <div>
        <div className="sqr-label">Result</div>
        <pre className="sqr-code">{JSON.stringify(run.result, null, 2)}</pre>
      </div>
    )}
  </div>
);

/**
 * Run one saved step against a sample event and read the record: what it called,
 * what came back, what it logged. The confidence step before saving — the same
 * record a real delivery produces, without touching a delivery.
 */
export const StageQuickRun = ({
  integrationId,
  stage,
  sample,
  hasUnsavedEdits = false,
}: {
  integrationId?: string;
  stage: StageConfig;
  sample?: Record<string, unknown>;
  /** The form has changes that are not saved: the run uses the saved step, not them. */
  hasUnsavedEdits?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const run = useMutation({ mutationFn: testDelivery });

  // A dry run reads the stored integration; an unsaved draft has nothing to run.
  if (!integrationId) return null;

  const start = () => {
    setOpen(true);
    run.mutate({ integrationId, stageIds: [stage.id], sample: { event: sample || {} } });
  };

  const record = run.data?.records?.[0] || null;

  const content = (
    <div className="sqr-panel">
      {run.isPending && <StatePanel glyph="connecting" tone="busy" size="compact" title="Running the step" />}
      {run.isError && (
        <p className="sqr-error">{(run.error as Error)?.message || 'The step could not run'}</p>
      )}
      {run.data?.declaration && (
        <div className="sqr-declaration">
          <p className="sqr-muted">{resultHeader(run.data.declaration)}</p>
          {destinationsLine(run.data.declaration) && <p className="sqr-muted">{destinationsLine(run.data.declaration)}</p>}
          <p className="sqr-muted">{targetLine(run.data.declaration)}</p>
          {omittedLine(run.data.declaration) && <p className="sqr-muted">{omittedLine(run.data.declaration)}</p>}
          {hasUnsavedEdits && <p className="sqr-muted">You have unsaved changes. This ran the saved step, so they were not tested.</p>}
        </div>
      )}
      {record && <RunResult run={record} />}
      {!run.isPending && !run.isError && !record && <p className="sqr-muted">Nothing to show yet.</p>}
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      content={content}
      placement="bottomRight"
      title={`Run ${stage.name}`}
    >
      <Button size="small" type="text" loading={run.isPending} onClick={start} aria-label={TEST_LABELS.simulateSavedSteps} title={TEST_LABELS.simulateSavedSteps}>
        Simulate
      </Button>
    </Popover>
  );
};
