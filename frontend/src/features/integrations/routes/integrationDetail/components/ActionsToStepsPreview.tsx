import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { getActionsToStepsPreview, setActionsToStepsOptIn, type ActionsToStepsPreview as Preview } from '../../../../../services/api';

export function ActionsToStepsPreview({ integrationId, enabled, isReadOnly = false }: { integrationId?: string; enabled: boolean; isReadOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const queryClient = useQueryClient();
  const previewMutation = useMutation({
    mutationFn: () => getActionsToStepsPreview(String(integrationId)),
    onSuccess: (data) => { setPreview(data); setOpen(true); },
  });
  const optInMutation = useMutation({
    mutationFn: (next: boolean) => setActionsToStepsOptIn(String(integrationId), next),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['integration', integrationId] });
      setPreview((current) => current ? { ...current, optIn: !enabled } : current);
    },
  });

  if (!integrationId) return null;

  return (
    <Stack as="section" direction="horizontal" gap={1} aria-label="Actions to steps conversion">
      <Button
        label="Engine preview"
        variant="ghost"
        isLoading={previewMutation.isPending}
        onClick={() => previewMutation.mutate()}
      />
      {enabled && !isReadOnly && (
        <Button label="Opt out · use legacy actions" variant="ghost" isLoading={optInMutation.isPending} onClick={() => optInMutation.mutate(false)} />
      )}
      <Dialog
        isOpen={open}
        onOpenChange={setOpen}
        aria-label="Convert to steps · preview"
        width={640}
      >
        <Stack gap={3} padding={4}>
        <Text type="large">Convert to steps · preview</Text>
        {preview && (
          <Stack as="section" gap={2}>
            <Text as="p" type="supporting">Opt-in is per integration; integrations keep the current engine by default. Dry run only. This preview changes no integration settings. The opt-in switch is saved only when you choose a button below.</Text>
            <Text as="p" type="label" weight="semibold">Action list → generated steps</Text>
            <Card padding={2} variant="muted">
              <pre>{JSON.stringify(preview.diff, null, 2)}</pre>
            </Card>
          </Stack>
        )}
        {previewMutation.isError && <Text as="p" color="secondary">Could not load the conversion preview. Retry after the integration finishes loading.</Text>}
        <Stack direction="horizontal" gap={2} justify="end">
          <Button label="Close preview" variant="secondary" onClick={() => setOpen(false)} />
          {!isReadOnly && (
            <Button
              label={enabled ? 'Opt out · use legacy actions' : 'Opt in to steps'}
              variant={enabled ? 'secondary' : 'primary'}
              isLoading={optInMutation.isPending}
              onClick={() => optInMutation.mutate(!enabled)}
            />
          )}
        </Stack>
        </Stack>
      </Dialog>
    </Stack>
  );
}
