import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { DropdownMenu, DropdownMenuDivider, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useState } from 'react';
import type { SavedView } from '../../../services/saved-views';
import { rangeSummary } from '../utils/savedViews';

interface SavedViewsMenuProps {
  views: SavedView[];
  canShare: boolean;
  onApply: (view: SavedView) => void;
  onSave: (name: string, shared: boolean) => Promise<void> | void;
  onDelete: (view: SavedView) => Promise<void> | void;
}

const sharedNote = (view: SavedView) => (view.shared ? (view.mine ? ' · shared by you' : ' · shared') : '');

/** Open, save and delete saved views for the logs list. Private by default; sharing is explicit. */
export const SavedViewsMenu = ({ views, canShare, onApply, onSave, onDelete }: SavedViewsMenuProps) => {
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);

  const close = () => {
    setSaving(false);
    setName('');
    setShared(false);
  };
  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSave(name.trim(), shared);
      close();
    } finally {
      setBusy(false);
    }
  };
  const mine = views.filter((view) => view.mine);

  return (
    <>
      <DropdownMenu button={{ label: `Saved views${views.length ? ` (${views.length})` : ''}`, 'aria-label': 'Saved views', size: 'sm', variant: 'secondary' }}>
        {views.map((view) => (
          <DropdownMenuItem
            key={view.id}
            label={`${view.name}${sharedNote(view)}`}
            description={rangeSummary(view.dateRange)}
            onClick={() => onApply(view)}
          />
        ))}
        {views.length > 0 && <DropdownMenuDivider />}
        <DropdownMenuItem label="Save current filters as a view" onClick={() => setSaving(true)} />
        {mine.map((view) => (
          <DropdownMenuItem key={`delete-${view.id}`} label={`Delete "${view.name}"`} variant="destructive" onClick={() => void onDelete(view)} />
        ))}
      </DropdownMenu>
      <Dialog isOpen={saving} onOpenChange={(open) => (open ? setSaving(true) : close())} aria-label="Save view" purpose="form" width={480} padding={5}>
        <Stack gap={4}>
          <Heading level={2}>Save view</Heading>
          <TextInput label="View name" placeholder="View name" value={name} onChange={(value) => setName(value.slice(0, 80))} />
          <Text type="supporting" color="secondary">
            Saves the filters and date range on screen. Search text is not saved. Relative ranges such as "Last 7 days" stay relative.
          </Text>
          {canShare ? (
            <CheckboxInput label="Share with everyone in this organization" value={shared} onChange={(checked) => setShared(checked)} />
          ) : (
            <Text type="supporting" color="secondary">Only you can see this view.</Text>
          )}
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={close} />
            <Button label="Save view" variant="primary" isDisabled={!name.trim()} isLoading={busy} onClick={() => void submit()} />
          </Stack>
        </Stack>
      </Dialog>
    </>
  );
};
