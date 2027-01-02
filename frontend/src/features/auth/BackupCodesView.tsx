import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import { Icon as GatewayIcon } from '../../components/common/Icon';
import { copyTextToClipboard } from '../../utils/clipboard';
import { downloadBackupCodes } from './mfa-helpers';
import './mfa.css';

interface BackupCodesViewProps {
  codes: string[];
  doneLabel?: string;
  onDone: () => void;
}

/** Shows one-time backup codes with Copy and Download actions and an explicit save confirmation. */
export function BackupCodesView({ codes, doneLabel = 'I have saved them', onDone }: BackupCodesViewProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(codes.join('\n'));
    if (ok) setCopied(true);
  };

  return (
    <Stack gap={3}>
      <Text weight="semibold">Save your backup codes</Text>
      <Banner
        status="warning"
        title="You will only see these codes once"
        description="Each code works once if you lose your phone. Keep them somewhere safe."
      />
      <ul className="mfa-backup-grid" aria-label="Backup codes">
        {codes.map((code) => (
          <li key={code} className="mfa-backup-code">
            {code}
          </li>
        ))}
      </ul>
      <Stack direction="horizontal" gap={2} wrap="wrap">
        <Button
          label={copied ? 'Copied' : 'Copy'}
          variant="secondary"
          icon={<GatewayIcon name={copied ? 'CheckOutlined' : 'CopyOutlined'} aria-hidden="true" />}
          onClick={() => void handleCopy()}
        />
        <Button
          label="Download"
          variant="secondary"
          icon={<GatewayIcon name="DownloadOutlined" aria-hidden="true" />}
          onClick={() => downloadBackupCodes(codes)}
        />
      </Stack>
      <Button label={doneLabel} variant="primary" width="100%" onClick={onDone} />
    </Stack>
  );
}
