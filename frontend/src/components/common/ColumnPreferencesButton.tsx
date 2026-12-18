import { useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Divider } from '@astryxdesign/core/Divider';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Popover } from '@astryxdesign/core/Popover';
import { Text } from '@astryxdesign/core/Text';
import { Icon as GatewayIcon } from './Icon';
import type { ColumnPreferences } from '../../services/workspace-preferences';
import './ColumnPreferencesButton.css';

export interface ColumnPreferenceOption {
  key: string;
  label: string;
}

interface ColumnPreferencesButtonProps {
  columns: ColumnPreferenceOption[];
  preferences: ColumnPreferences;
  pinnedKeys?: string[];
  onToggleVisibility: (columnKey: string, visible: boolean) => void;
  onChangeOrder: (order: string[]) => void;
  onReset: () => void;
}

export function ColumnPreferencesButton({
  columns,
  preferences,
  pinnedKeys = [],
  onToggleVisibility,
  onChangeOrder,
  onReset,
}: ColumnPreferencesButtonProps) {
  const [isOpen, setIsOpen] = useState(false);
  const pinnedSet = useMemo(() => new Set(pinnedKeys), [pinnedKeys]);

  const orderedColumns = useMemo(() => {
    if (preferences.order.length === 0) return columns;
    const indexByKey = new Map(preferences.order.map((key, index) => [key, index]));
    return [...columns].sort((a, b) => {
      const idxA = indexByKey.get(a.key) ?? Number.MAX_SAFE_INTEGER;
      const idxB = indexByKey.get(b.key) ?? Number.MAX_SAFE_INTEGER;
      return idxA - idxB;
    });
  }, [columns, preferences.order]);

  const moveColumn = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= orderedColumns.length) return;
    const nextOrder = orderedColumns.map((col) => col.key);
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(target, 0, moved);
    onChangeOrder(nextOrder);
  };

  const hasCustomizations =
    Object.keys(preferences.visibility).length > 0 ||
    preferences.order.length > 0 ||
    Object.keys(preferences.widths).length > 0;

  return (
    <Popover
      isOpen={isOpen}
      onOpenChange={setIsOpen}
      label="Customize columns"
      placement="below"
      alignment="end"
      content={
        isOpen ? (
          <div className="column-prefs-panel">
            <Text type="label" size="sm">
              Columns
            </Text>
            <div className="column-prefs-list" role="list" aria-label="Table columns">
              {orderedColumns.map((col, index) => {
                const isPinned = pinnedSet.has(col.key);
                const isVisible = isPinned ? true : preferences.visibility[col.key] !== false;
                return (
                  <div key={col.key} className="column-prefs-row" role="listitem">
                    <CheckboxInput
                      size="sm"
                      label={col.label}
                      value={isVisible}
                      isDisabled={isPinned}
                      onChange={(checked) => onToggleVisibility(col.key, checked)}
                    />
                    <div className="column-prefs-order-actions">
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label={`Move ${col.label} up`}
                        icon={<GatewayIcon name="UpOutlined" aria-hidden="true" />}
                        isDisabled={index === 0}
                        onClick={() => moveColumn(index, -1)}
                      />
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label={`Move ${col.label} down`}
                        icon={<GatewayIcon name="DownOutlined" aria-hidden="true" />}
                        isDisabled={index === orderedColumns.length - 1}
                        onClick={() => moveColumn(index, 1)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <Divider />
            <Button
              size="sm"
              variant="ghost"
              label="Reset columns"
              isDisabled={!hasCustomizations}
              onClick={() => {
                onReset();
                setIsOpen(false);
              }}
            />
          </div>
        ) : null
      }
    >
      <Button
        size="sm"
        variant="secondary"
        label="Columns"
        icon={<GatewayIcon name="SettingOutlined" aria-hidden="true" />}
      />
    </Popover>
  );
}
