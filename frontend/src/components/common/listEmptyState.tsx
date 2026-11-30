import type { ReactNode } from 'react';
import { Button } from './LegacyButton';

/**
 * One empty state for every list, so a table without rows never falls back to a
 * bare "No records found": it names the object, says why it may be empty, and
 * offers the one action that helps — clear the filters, or create the first one.
 */
export const listEmptyState = ({
  entity,
  plural = `${entity}s`,
  hasFilters = false,
  onClearFilters,
  onCreate,
  createLabel,
  hint,
}: {
  entity: string;
  plural?: string;
  hasFilters?: boolean;
  onClearFilters?: () => void;
  onCreate?: () => void;
  createLabel?: string;
  hint?: string;
}): { title: string; description?: string; action?: ReactNode } => {
  if (hasFilters) {
    return {
      title: `No ${plural} match these filters`,
      description: 'Try a different search, or clear the active filters.',
      action: onClearFilters ? <Button onClick={onClearFilters}>Clear filters</Button> : undefined,
    };
  }
  return {
    title: `No ${plural} yet`,
    description: hint || `When there is a ${entity}, it appears here.`,
    action: onCreate && createLabel ? <Button onClick={onCreate}>{createLabel}</Button> : undefined,
  };
};
