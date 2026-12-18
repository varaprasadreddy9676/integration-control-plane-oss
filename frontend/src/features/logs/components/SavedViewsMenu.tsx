import { useState } from 'react';
import { Button } from '../../../components/common/LegacyButton';
import { Text } from '@astryxdesign/core/Text';
import { Checkbox, Dropdown, Input, Modal } from '@/components/common/LegacyAntdControls';
import type { SavedView } from '../../../services/saved-views';
import { rangeSummary } from '../utils/savedViews';

interface SavedViewsMenuProps {
  views: SavedView[];
  canShare: boolean;
  onApply: (view: SavedView) => void;
  onSave: (name: string, shared: boolean) => Promise<void> | void;
  onDelete: (view: SavedView) => Promise<void> | void;
}

/** Open, save and delete saved views for the logs list. Private by default; sharing is explicit. */
export const SavedViewsMenu = ({ views, canShare, onApply, onSave, onDelete }: SavedViewsMenuProps) => {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);

  const close = () => { setSaving(false); setName(''); setShared(false); };
  const submit = async () => {
    if (!name.trim()) return;
    await onSave(name.trim(), shared);
    close();
  };

  const items = [
    ...views.map((view) => ({
      key: view.id,
      label: (
        <span>
          {view.name}
          {view.shared ? (view.mine ? ' · shared by you' : ' · shared') : ''}
          <br />
          <Text type="supporting" color="secondary">{rangeSummary(view.dateRange)}</Text>
        </span>
      ),
      onClick: () => onApply(view),
    })),
    ...(views.length > 0 ? [{ type: 'divider' as const }] : []),
    { key: 'save', label: 'Save current filters as a view', onClick: () => setSaving(true) },
    ...views.filter((view) => view.mine).map((view) => ({
      key: `delete-${view.id}`,
      label: `Delete "${view.name}"`,
      danger: true,
      onClick: () => onDelete(view),
    })),
  ];

  return (
    <>
      <Dropdown trigger={['click']} menu={{ items }}>
        <Button size="small" aria-label="Saved views">Saved views{views.length ? ` (${views.length})` : ''}</Button>
      </Dropdown>
      <Modal title="Save view" open={saving} onCancel={close} onOk={submit} okText="Save view" okButtonProps={{ disabled: !name.trim() }}>
        <Input aria-label="View name" placeholder="View name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        <p>Saves the filters and date range on screen. Search text is not saved. Relative ranges such as "Last 7 days" stay relative.</p>
        {canShare ? (
          <Checkbox checked={shared} onChange={(event) => setShared(event.target.checked)}>
            Share with everyone in this organization
          </Checkbox>
        ) : (
          <Text type="supporting" color="secondary">Only you can see this view.</Text>
        )}
      </Modal>
    </>
  );
};
