import { Check } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { cx } from './fieldShared';
import type { Choice } from './selectOptions';

interface OptionListProps {
  id: string;
  label?: string;
  choices: Choice[];
  activeIndex: number;
  isSelected: (choice: Choice) => boolean;
  isMultiple?: boolean;
  onPick: (choice: Choice) => void;
  onHover: (index: number) => void;
  empty?: ReactNode;
}

export const optionId = (listId: string, index: number) => `${listId}-${index}`;

/** The listbox under Select and AutoComplete. Focus stays in the field, which points here with aria-activedescendant. */
export const OptionList = ({ id, label, choices, activeIndex, isSelected, isMultiple, onPick, onHover, empty }: OptionListProps) => {
  const active = useRef<HTMLDivElement | null>(null);
  // Runs whenever the active row moves.
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  if (!choices.length) {
    return (
      <div className="ui-select-list__empty" role="status">
        {empty}
      </div>
    );
  }
  return (
    <div id={id} role="listbox" aria-label={label ?? 'Options'} aria-multiselectable={isMultiple || undefined} className="ui-select-list">
      {choices.map((choice, index) => {
        const selected = isSelected(choice);
        const startsGroup = choice.group != null && choice.group !== choices[index - 1]?.group;
        return [
          startsGroup && (
            <div key={`group-${index}`} role="presentation" className="ui-select-list__group">
              {choice.group}
            </div>
          ),
          // Keys are handled by the field, which keeps focus.
          <div
            key={`${index}:${String(choice.value)}`}
            ref={index === activeIndex ? active : undefined}
            id={optionId(id, index)}
            role="option"
            tabIndex={-1}
            title={choice.title}
            aria-selected={selected}
            aria-disabled={choice.disabled || undefined}
            className={cx('ui-select-option', index === activeIndex && 'ui-select-option--active', selected && 'ui-select-option--selected')}
            onMouseMove={() => index !== activeIndex && !choice.disabled && onHover(index)}
            onClick={() => onPick(choice)}
          >
            <span className="ui-select-option__content">{choice.content}</span>
            {selected && <Check size={14} aria-hidden="true" />}
          </div>,
        ];
      })}
    </div>
  );
};
