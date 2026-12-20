import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@astryxdesign/core/Button';
import { Popover } from '@astryxdesign/core/Popover';
import { useNotify } from '../../../../../hooks/useNotify';
import { StatusBadge } from '../../../../../components/common/StatusBadge';
import { StatePanel } from '../../../../../components/common/StatePanel';
import { probeIntegrationCredential } from '../../../../../services/api';
import type { CredentialProbe } from '../../../../../services/api';
import { buildCurl } from '../../../../../utils/curl';
import { copyTextToClipboard } from '../../../../../utils/clipboard';
import './credential-check.css';

const VARIANT: Record<CredentialProbe['outcome'], 'success' | 'warning' | 'error' | 'neutral'> = {
  ok: 'success',
  reachable: 'warning',
  'credential-refused': 'error',
  'partner-error': 'warning',
  unreachable: 'neutral',
};

const LABEL: Record<CredentialProbe['outcome'], string> = {
  ok: 'Accepted',
  reachable: 'Answered',
  'credential-refused': 'Refused',
  'partner-error': 'Partner failing',
  unreachable: 'No answer',
};

/**
 * Ask the partner whether it still accepts this integration's credential: one
 * HEAD through the recorder, so the probe is masked and readable as a cURL.
 * The point is to learn this before a business event fails.
 */
export const CredentialCheckButton = ({ integrationId }: { integrationId?: string }) => {
  const [open, setOpen] = useState(false);
  const notify = useNotify();
  const probe = useMutation({ mutationFn: () => probeIntegrationCredential(String(integrationId)) });

  if (!integrationId) return null;

  const start = () => {
    setOpen(true);
    probe.mutate();
  };

  const result = probe.data;
  const call = result?.record?.calls?.[0];
  const curl = call
    ? buildCurl({ method: call.method, url: call.url, headers: call.requestHeaders })
    : '';

  const content = (
    <div className="cck-panel">
      {probe.isPending && <StatePanel glyph="connecting" tone="busy" size="compact" title="Asking the partner" />}
      {probe.isError && <p className="cck-error">{(probe.error as Error)?.message || 'The check could not run'}</p>}
      {result && (
        <>
          <div className="cck-head">
            <StatusBadge label={LABEL[result.outcome]} variant={VARIANT[result.outcome]} showIcon={false} />
            {result.statusCode ? <span className="cck-muted">HTTP {result.statusCode}</span> : null}
            <span className="cck-muted">{result.durationMs} ms</span>
          </div>
          <p className="cck-message">{result.message}</p>
          {curl && (
            <div>
              <div className="cck-caption">The probe</div>
              <pre className="cck-code">{curl}</pre>
              <Button
                size="sm"
                variant="ghost"
                label="Copy cURL"
                onClick={async () => {
                  const copied = await copyTextToClipboard(curl);
                  if (copied) notify.success('cURL copied');
                  else notify.error('Could not copy');
                }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <Popover
      isOpen={open}
      onOpenChange={setOpen}
      label="Credential check"
      placement="below"
      alignment="end"
      content={open ? content : null}
    >
      <Button variant="ghost" label="Check credential" onClick={start} isLoading={probe.isPending} />
    </Popover>
  );
};
