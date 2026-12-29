import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Switch } from '@astryxdesign/core/Switch';
import { useToast } from '@astryxdesign/core/Toast';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { celebrateActivation } from '../../../design-system/delight';
import type { IntegrationConfig } from '../../../mocks/types';
import { enableIntegration, getHeldPreview, holdIntegration, sendHeldNow } from '../../../services/api';

interface Props {
  record: IntegrationConfig;
  readOnly?: boolean;
  showState?: boolean;
}

export function PauseSwitch({ record, readOnly, showState }: Props) {
  const { id, name, updatedAt, isActive, holdPaused } = record;
  const sending = isActive && !holdPaused;
  const action = sending ? 'Pause' : isActive ? 'Resume' : 'Turn on';
  const client = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<{ waiting: number; version: string }>();
  const [offerUndo, setOfferUndo] = useState(false);
  const disabled = readOnly || record.isInherited;
  const undoShown = useRef(false);

  async function change(confirmedVersion?: string) {
    if (disabled || busy) return;
    setBusy(true);
    setOfferUndo(false);
    let refresh = true;
    try {
      if (confirmedVersion === undefined && sending) {
        await holdIntegration(id, updatedAt);
        undoShown.current = false;
        setOfferUndo(true);
      } else if (confirmedVersion === undefined && !isActive) {
        await enableIntegration(id, updatedAt);
        celebrateActivation();
        toast({ body: 'Integration turned on' });
      } else {
        if (confirmedVersion === undefined) {
          const preview = await getHeldPreview(id);
          if (preview.waiting > 0) {
            refresh = false;
            setConfirmation({ waiting: preview.waiting, version: updatedAt });
            return;
          }
        }
        await sendHeldNow(id, confirmedVersion ?? updatedAt);
        toast({ body: 'Sending resumed' });
      }
    } catch (error) {
      toast({ type: 'error', body: error instanceof Error ? error.message : 'Could not change integration status' });
    } finally {
      if (confirmedVersion !== undefined) setConfirmation(undefined);
      if (refresh) await Promise.all([
        client.invalidateQueries({ queryKey: ['integrations'] }),
        client.invalidateQueries({ queryKey: ['integration', id] }),
      ]);
      setBusy(false);
    }
  }

  // Hold returns no version. Offer Undo only once the refreshed record can supply it.
  useEffect(() => {
    if (undoShown.current || !offerUndo || busy || disabled || !holdPaused || !isActive) return;
    undoShown.current = true;
    return toast({
      body: `${name} paused. New events are held.`,
      endContent: <Button size="sm" label="Undo" onClick={() => void change()} />,
    });
  }, [offerUndo, busy, disabled, holdPaused, isActive, id, name, updatedAt, toast]);

  return (
    <>
      {showState && (
        <StatusBadge status={sending ? 'ON' : isActive ? 'HOLDING' : 'OFF'} label={sending ? 'On' : isActive ? 'Holding' : 'Off'} variant={sending ? 'success' : isActive ? 'warning' : 'neutral'} size="small" />
      )}
      <Switch size="sm" label={`${action} ${name}`} isLabelHidden value={sending} isDisabled={disabled || busy} onChange={() => void change()} />
      {confirmation && (
        <AlertDialog
          isOpen
          title={`Send ${confirmation.waiting} held ${confirmation.waiting === 1 ? 'event' : 'events'} now?`}
          description={`${name} will send the oldest events first, five per second, then resume normal sending.`}
          cancelLabel="Keep holding"
          actionLabel="Send now"
          isActionLoading={busy}
          onOpenChange={(open) => { if (!open) setConfirmation(undefined); }}
          onAction={() => change(confirmation.version)}
        />
      )}
    </>
  );
}
