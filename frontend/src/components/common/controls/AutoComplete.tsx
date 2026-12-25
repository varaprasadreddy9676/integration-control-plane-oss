import { X } from 'lucide-react';
import { type InputHTMLAttributes, type KeyboardEvent, useId, useRef, useState } from 'react';
import { type ControlSize, type ControlStatus, cx, fieldClass, useFieldStatus } from './fieldShared';
import { useFieldPopup } from './fieldPopup';
import { OptionList, optionId } from './OptionList';
import { buildChoices, type Choice, type FilterOption, filterChoices, nextEnabled, type SelectOption } from './selectOptions';
import './input.css';

type NativeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'size' | 'type'>;

export interface AutoCompleteProps extends NativeProps {
  value?: string | null;
  /** The typed text or the chosen option's value; undefined after the clear button. */
  onChange?: (value: string | undefined, option?: any) => void;
  options?: readonly SelectOption[];
  filterOption?: FilterOption;
  allowClear?: boolean;
  size?: ControlSize;
  status?: ControlStatus;
}

/** A text field that suggests values but accepts any text. */
export const AutoComplete = (props: AutoCompleteProps) => {
  const { value, onChange, options, filterOption, allowClear, size, status, className, style, disabled, onBlur, onKeyDown, ...rest } = props;
  const listId = `${useId()}-list`;
  const fieldStatus = useFieldStatus(status);
  const inputRef = useRef<HTMLInputElement>(null);
  const [inner, setInner] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const text = String(('value' in props ? value : inner) ?? '');
  const visible = filterChoices(buildChoices(options, null), text, filterOption);
  const showsPopup = open && !disabled && visible.length > 0;
  const { anchorRef, render } = useFieldPopup(showsPopup, () => setOpen(false));
  const name = rest['aria-label'] ?? rest.placeholder;

  const commit = (next: string | undefined, option?: SelectOption) => {
    if (!('value' in props)) setInner(next);
    setActive(-1);
    onChange?.(next, option);
  };
  const pick = (choice: Choice) => {
    if (choice.disabled) return;
    commit(String(choice.value), choice.raw);
    setOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!showsPopup) setOpen(true);
      else setActive(nextEnabled(visible, active < 0 && event.key === 'ArrowUp' ? visible.length : active, event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter' && showsPopup && visible[active]) {
      event.preventDefault();
      pick(visible[active]);
    } else if (event.key === 'Escape' && showsPopup) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <>
      <span ref={anchorRef} className={cx(fieldClass({ size, status: fieldStatus, disabled }), 'ui-input ui-autocomplete', className)} style={style}>
        <input
          autoComplete="off"
          aria-invalid={fieldStatus === 'error' || undefined}
          {...rest}
          ref={inputRef}
          type="text"
          role="combobox"
          aria-haspopup="listbox"
          aria-autocomplete="list"
          aria-expanded={showsPopup}
          aria-controls={showsPopup ? listId : undefined}
          aria-activedescendant={showsPopup && active >= 0 ? optionId(listId, active) : undefined}
          disabled={disabled}
          value={text}
          onChange={(event) => {
            commit(event.target.value);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          onBlur={(event) => {
            setOpen(false);
            onBlur?.(event);
          }}
        />
        {allowClear && text && !disabled && (
          <button
            type="button"
            className="ui-field__button"
            aria-label={`Clear ${name ?? 'text'}`}
            onClick={() => {
              commit(undefined);
              inputRef.current?.focus();
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </span>
      {render(
        <OptionList
          id={listId}
          label={name}
          choices={visible}
          activeIndex={active}
          isSelected={(choice) => String(choice.value) === text}
          onPick={pick}
          onHover={setActive}
        />
      )}
    </>
  );
};
