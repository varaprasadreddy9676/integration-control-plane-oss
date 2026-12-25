import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { nodeText } from './fieldShared';
import type { SelectValue } from './selectOptions';

interface SelectTagsProps {
  values: SelectValue[];
  labelOf: (value: SelectValue) => ReactNode;
  limit?: number;
  disabled?: boolean;
  onRemove: (value: SelectValue) => void;
}

/** The chosen values of a multiple select. Backspace in the field removes the last one, so the buttons skip the tab order. */
export const SelectTags = ({ values, labelOf, limit = values.length, disabled, onRemove }: SelectTagsProps) => (
  <>
    {values.slice(0, limit).map((value) => {
      const label = labelOf(value);
      return (
        <span key={`${typeof value}:${String(value)}`} className="ui-select__tag">
          <span className="ui-select__tag-text">{label}</span>
          {!disabled && (
            <button type="button" tabIndex={-1} aria-label={`Remove ${nodeText(label)}`} onClick={() => onRemove(value)}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </span>
      );
    })}
    {values.length > limit && <span className="ui-select__tag">+ {values.length - limit}</span>}
  </>
);
