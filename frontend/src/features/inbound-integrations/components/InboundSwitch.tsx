import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Switch } from '@astryxdesign/core/Switch';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { celebrateActivation } from '../../../design-system/delight';
import { getInboundIntegration, updateInboundIntegration } from '../../../services/api';

export function InboundState({ active }: { active: boolean }) {
  return (
    <StatusBadge
      status={active ? 'ACTIVE' : 'INACTIVE'}
      label={active ? 'Active' : 'Off'}
      variant={active ? 'success' : 'neutral'}
      size="small"
    />
  );
}

interface Props {
  id: string;
  record: { name: string; isActive: boolean };
  disabled?: boolean;
  message: { success: (text: string) => unknown; error: (text: string) => unknown };
}

export function InboundSwitch({ id, record, disabled, message }: Props) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const { isActive, name } = record;

  async function change(next: boolean) {
    if (busy || disabled) return;
    setBusy(true);
    try {
      const latest = await getInboundIntegration(id);
      if (!latest) throw new Error('Could not load the latest settings for this integration.');
      await updateInboundIntegration(id, { ...latest, isActive: next });
      if (next) celebrateActivation();
      message.success(next ? 'Integration turned on' : 'Integration turned off');
      await Promise.all([
        client.invalidateQueries({ queryKey: ['inbound-integrations'] }),
        client.invalidateQueries({ queryKey: ['inbound-integration', id] }),
        client.invalidateQueries({ queryKey: ['integration-draft', 'inbound', id] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : 'Could not update the integration');
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  return (
    <>
      <Switch
        size="sm"
        label={`Turn ${isActive ? 'off' : 'on'} ${name}`}
        isLabelHidden
        value={!!isActive}
        isDisabled={disabled || busy}
        onChange={() => (isActive ? setConfirm(true) : void change(true))}
      />
      {confirm && (
        <AlertDialog
          isOpen
          title={`Turn off ${name}?`}
          description="Callers will get an error until you turn it on again."
          actionLabel="Turn off"
          isActionLoading={busy}
          onOpenChange={setConfirm}
          onAction={() => change(false)}
        />
      )}
    </>
  );
}
