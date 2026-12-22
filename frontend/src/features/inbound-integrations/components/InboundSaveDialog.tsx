import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Stack } from '@astryxdesign/core/Stack';

const labels: Record<string, string> = {
  name: 'Name',
  type: 'Address',
  isActive: 'On/off state',
  targetUrl: 'Target URL',
  inboundAuthType: 'Caller authentication',
  inboundAuthConfig: 'Caller credentials',
  outgoingAuthType: 'Service authentication',
  outgoingAuthConfig: 'Service credentials',
  requestTransformation: 'Request script',
  responseTransformation: 'Response script',
  rateLimits: 'Rate limit',
  requestPolicy: 'Request policy',
  actions: 'Message or delivery settings',
  stagesPaused: 'Paused stages',
  customHeaders: 'Custom headers',
  httpMethod: 'Request method',
  timeout: 'Timeout',
  retryCount: 'Retries',
  maxInboundFileSizeMb: 'Maximum file size',
  streamResponse: 'Response streaming',
  contentType: 'Content type',
  direction: 'Direction',
};

export function InboundSaveDialog({
  changes,
  busy,
  onClose,
  onSave,
}: {
  changes: Record<string, unknown>;
  busy: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  const fields = Object.keys(changes).filter((key) => key !== 'rateLimits' || !changes.requestPolicy);
  return (
    <Dialog
      isOpen
      purpose="form"
      aria-label="Save changes"
      onOpenChange={(open) => {
        if (!busy && !open) onClose();
      }}
    >
      <Stack direction="vertical" gap={3} padding={4}>
        <strong>Save changes?</strong>
        <div>These changes take effect immediately.</div>
        <ul className="console-margin-none">
          {fields.map((key) => (
            <li key={key}>
              {key === 'isActive' && changes.isActive ? 'Turn on this integration' : (labels[key] ?? 'Other settings')}
            </li>
          ))}
        </ul>
        <Stack direction="horizontal" gap={2} justify="end" wrap="wrap">
          <Button label="Keep editing" variant="secondary" isDisabled={busy} onClick={onClose} />
          <Button label="Save" variant="primary" isLoading={busy} onClick={onSave} />
        </Stack>
      </Stack>
    </Dialog>
  );
}
