import { useEffect, useState } from 'react';
import { Modal } from '@/components/common/LegacyAntdControls';
import { Text } from '@astryxdesign/core/Text';
import { getDlqReplayEligibility, getReplayEligibility } from '../../../services/api';
import type { ReplayEligibility } from '../utils/replayEligibility';
import { sendBlockedBecause } from '../utils/replayEligibility';
import { ReplayVerdict } from './ReplayVerdict';

/**
 * The confirm step of every replay entry point. It asks the server whether the delivery may be
 * sent again (read only), shows the verdict, and only then lets the person confirm. The server
 * decides again when the action runs.
 */
export const ReplayConfirmModal = ({
  open,
  kind = 'log',
  id,
  title,
  okText,
  description,
  danger,
  confirmLoading,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  kind?: 'log' | 'dlq';
  id: string | null;
  title: string;
  okText: string;
  description?: string;
  danger?: boolean;
  confirmLoading?: boolean;
  onConfirm: (choices: { confirmChangedTarget: boolean }) => void | Promise<void>;
  onCancel: () => void;
}) => {
  const [confirmed, setConfirmed] = useState(false);
  const [data, setData] = useState<ReplayEligibility | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');

  // Asked once, when the person opens the dialog (read only). Never on a timer.
  useEffect(() => {
    if (!open || !id) return;
    let current = true;
    setConfirmed(false);
    setData(undefined);
    setState('loading');
    (kind === 'dlq' ? getDlqReplayEligibility(id) : getReplayEligibility(id))
      .then((answer) => {
        if (!current) return;
        setData(answer);
        setState('idle');
      })
      .catch(() => {
        if (current) setState('failed');
      });
    return () => {
      current = false;
    };
  }, [open, id, kind]);

  const blockedBecause = state === 'failed' ? 'Could not check whether this can be sent again' : sendBlockedBecause(data, { confirmedChangedTarget: confirmed });

  return (
    <Modal
      open={open}
      title={title}
      okText={okText}
      cancelText="Cancel"
      okButtonProps={{ disabled: blockedBecause !== null, danger }}
      confirmLoading={confirmLoading}
      onOk={() => void onConfirm({ confirmChangedTarget: confirmed })}
      onCancel={onCancel}
      destroyOnClose
    >
      {description && <Text>{description}</Text>}
      <ReplayVerdict
        eligibility={data}
        loading={state === 'loading'}
        failed={state === 'failed'}
        confirmed={confirmed}
        onConfirmChange={setConfirmed}
      />
    </Modal>
  );
};
