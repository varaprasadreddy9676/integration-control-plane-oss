import { ChevronDown, LoaderCircle, X } from 'lucide-react';
import { type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { type ControlSize, type ControlStatus, cx, fieldClass, nodeText, useFieldStatus } from './fieldShared';
import { useFieldPopup } from './fieldPopup';
import { OptionList, optionId } from './OptionList';
import { SelectTags } from './SelectTags';
import {
  buildChoices,
  type Choice,
  type FilterOption,
  filterChoices,
  nextEnabled,
  OptGroup,
  Option,
  type SelectOption,
  type SelectValue,
  splitTokens,
} from './selectOptions';
import './select.css';

type NativeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'size' | 'placeholder' | 'children' | 'type'>;

export interface SelectProps extends NativeProps {
  value?: any;
  /** One value, or an array in `multiple` and `tags` mode. Clearing one value gives undefined. */
  onChange?: (value: any, option?: any) => void;
  options?: readonly SelectOption[];
  children?: ReactNode;
  mode?: 'multiple' | 'tags';
  tokenSeparators?: string[];
  maxCount?: number;
  /** Selected labels to show before the rest are counted as "+ N". */
  maxTagCount?: number;
  showSearch?: boolean;
  filterOption?: FilterOption;
  optionFilterProp?: string;
  optionLabelProp?: string;
  allowClear?: boolean;
  loading?: boolean;
  notFoundContent?: ReactNode;
  placeholder?: ReactNode;
  suffixIcon?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  size?: ControlSize;
  status?: ControlStatus;
  style?: CSSProperties;
}

const toList = (value: unknown): SelectValue[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value as SelectValue]);

const SelectBase = (props: SelectProps) => {
  const {
    value, onChange, options, children, mode, tokenSeparators, maxCount, maxTagCount, showSearch, filterOption, optionFilterProp,
    optionLabelProp, allowClear, loading, notFoundContent = 'No options', placeholder, suffixIcon, open: openProp, onOpenChange,
    size, status, className, style, disabled, onBlur, onKeyDown, id, ...rest
  } = props;
  const isMultiple = mode !== undefined;
  const isSearchable = Boolean(showSearch) || isMultiple;
  const baseId = useId();
  const listId = `${baseId}-list`;
  const valueId = `${baseId}-value`;
  const fieldStatus = useFieldStatus(status);
  const inputRef = useRef<HTMLInputElement>(null);
  const pressed = useRef(false);

  const [innerValue, setInnerValue] = useState<any>(undefined);
  const [innerOpen, setInnerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [moved, setMoved] = useState<number | null>(null);

  const current = 'value' in props ? value : innerValue;
  const choices = useMemo(() => buildChoices(options, children, optionLabelProp), [options, children, optionLabelProp]);
  const byValue = useMemo(() => new Map(choices.map((choice) => [choice.value, choice])), [choices]);
  const selectedValues = isMultiple ? toList(current) : [];
  const isFull = isMultiple && maxCount !== undefined && selectedValues.length >= maxCount;
  const isSelected = (choice: Choice) => (isMultiple ? selectedValues.includes(choice.value) : current !== undefined && choice.value === current);

  const visible = useMemo(() => {
    const matches = filterChoices(choices, search, filterOption, optionFilterProp);
    const typed = search.trim();
    const isNew = mode === 'tags' && typed !== '' && !choices.some((choice) => String(choice.value) === typed);
    const created: Choice[] = isNew ? [{ value: typed, content: typed, selected: typed, text: typed, title: typed, disabled: false, raw: { value: typed, label: typed } }] : [];
    const all = [...created, ...matches];
    return isFull ? all.map((choice) => (selectedValues.includes(choice.value) ? choice : { ...choice, disabled: true })) : all;
  }, [choices, search, filterOption, optionFilterProp, mode, isFull, selectedValues]);

  const open = !disabled && (openProp ?? innerOpen);
  // Free-text tags without suggestions have nothing to show.
  const showsPopup = open && (visible.length > 0 || mode !== 'tags');
  const startIndex = search || isMultiple ? -1 : visible.findIndex(isSelected);
  const activeIndex = moved !== null && moved < visible.length ? moved : startIndex >= 0 ? startIndex : nextEnabled(visible, -1, 1);

  const setOpen = (next: boolean) => {
    if (disabled || next === open) return;
    setInnerOpen(next);
    setMoved(null);
    if (!next) setSearch('');
    onOpenChange?.(next);
  };
  const { anchorRef, render } = useFieldPopup(showsPopup, () => setOpen(false));

  const commit = (next: unknown, option?: unknown) => {
    if (!('value' in props)) setInnerValue(next);
    onChange?.(next, option);
  };
  const commitList = (next: SelectValue[]) => commit(next, next.map((item) => byValue.get(item)?.raw ?? { value: item, label: item }));

  const addTokens = (words: string[]) => {
    const found = words.flatMap((word): SelectValue[] => {
      const match = choices.find((choice) => String(choice.value) === word) ?? (mode === 'multiple' ? choices.find((choice) => choice.text === word) : undefined);
      if (match) return match.disabled ? [] : [match.value];
      return mode === 'tags' ? [word] : [];
    });
    const next = [...new Set([...selectedValues, ...found])].slice(0, maxCount === undefined ? undefined : Math.max(maxCount, selectedValues.length));
    if (next.length > selectedValues.length) commitList(next);
    setSearch('');
    setMoved(null);
  };

  const pick = (choice: Choice) => {
    if (choice.disabled) return;
    if (!isMultiple) {
      if (choice.value !== current) commit(choice.value, choice.raw);
      setOpen(false);
      return;
    }
    commitList(isSelected(choice) ? selectedValues.filter((item) => item !== choice.value) : [...selectedValues, choice.value]);
    if (search) setMoved(null);
    setSearch('');
  };

  const handleSearch = (text: string) => {
    const tokens = isMultiple ? splitTokens(text, tokenSeparators) : null;
    if (tokens) {
      addTokens(tokens);
      return;
    }
    setSearch(text);
    setMoved(null);
    setOpen(true);
  };

  const jumpTo = (letter: string) => {
    const order = visible.map((_, offset) => (activeIndex + 1 + offset + visible.length) % visible.length);
    const match = order.find((index) => !visible[index].disabled && visible[index].text.toLowerCase().startsWith(letter.toLowerCase()));
    if (match !== undefined) setMoved(match);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      if (open) setMoved(nextEnabled(visible, activeIndex, key === 'ArrowDown' ? 1 : -1));
      else setOpen(true);
    } else if (key === 'Enter') {
      event.preventDefault();
      if (showsPopup && visible[activeIndex]) pick(visible[activeIndex]);
      else setOpen(true);
    } else if (key === 'Escape' && showsPopup) {
      // One press closes the list only, not the dialog around it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (key === ' ' && (!isSearchable || (!open && !search))) {
      event.preventDefault();
      if (open && visible[activeIndex]) pick(visible[activeIndex]);
      else setOpen(true);
    } else if (key === 'Backspace' && isMultiple && !search && selectedValues.length) {
      commitList(selectedValues.slice(0, -1));
    } else if (!isSearchable && (key === 'Home' || key === 'End')) {
      event.preventDefault();
      if (open) setMoved(key === 'Home' ? nextEnabled(visible, -1, 1) : nextEnabled(visible, visible.length, -1));
    } else if (!isSearchable && key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setOpen(true);
      jumpTo(key);
    }
  };

  // A mouse press opens on mousedown; assistive technology may send only a click.
  const handlePress = (event: MouseEvent) => {
    if ((event.target as HTMLElement).closest('button')) return;
    if (event.type === 'mousedown') {
      pressed.current = true;
      if (event.target !== inputRef.current) event.preventDefault();
      inputRef.current?.focus();
    } else if (pressed.current) {
      pressed.current = false;
      return;
    }
    setOpen(!open || (isSearchable && search !== ''));
  };

  const chosen = isMultiple ? undefined : byValue.get(current);
  const single = isMultiple || current === undefined ? null : (chosen?.selected ?? (current === null || current === '' ? null : String(current)));
  const hasValue = isMultiple ? selectedValues.length > 0 : single !== null;
  const singleText = nodeText(single);
  const name = rest['aria-label'] ?? (typeof placeholder === 'string' ? placeholder : undefined);

  return (
    <>
      <div
        ref={anchorRef}
        className={cx(fieldClass({ size, status: fieldStatus, disabled }), 'ui-select', isMultiple && 'ui-select--multiple', open && 'ui-select--open', className)}
        style={style}
        onMouseDown={handlePress}
        onClick={handlePress}
      >
        <div className="ui-select__content">
          {isMultiple && (
            <SelectTags
              values={selectedValues}
              labelOf={(item) => byValue.get(item)?.selected ?? String(item)}
              limit={maxTagCount}
              disabled={disabled}
              onRemove={(item) => commitList(selectedValues.filter((other) => other !== item))}
            />
          )}
          {!isMultiple && hasValue && (
            <span id={valueId} className={cx('ui-select__value', search && 'ui-select__value--hidden')} title={singleText || undefined}>
              {single}
            </span>
          )}
          {!hasValue && !search && placeholder != null && <span className="ui-select__placeholder">{placeholder}</span>}
          <input
            autoComplete="off"
            aria-invalid={fieldStatus === 'error' || undefined}
            {...rest}
            ref={inputRef}
            id={id}
            type="text"
            size={1}
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={showsPopup}
            aria-controls={showsPopup ? listId : undefined}
            aria-activedescendant={showsPopup && activeIndex >= 0 ? optionId(listId, activeIndex) : undefined}
            aria-autocomplete={isSearchable ? 'list' : 'none'}
            aria-describedby={cx(rest['aria-describedby'], isSearchable && !isMultiple && hasValue && valueId) || undefined}
            // Drawn by .ui-select__placeholder; here it names a field that has no label.
            placeholder={typeof placeholder === 'string' ? placeholder : undefined}
            className={isSearchable ? undefined : 'ui-select__input--static'}
            disabled={disabled}
            readOnly={!isSearchable}
            value={isSearchable ? search : singleText}
            onChange={(event) => isSearchable && handleSearch(event.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={(event) => {
              if (mode === 'tags' && search.trim()) addTokens([search.trim()]);
              setOpen(false);
              onBlur?.(event);
            }}
          />
        </div>
        {allowClear && hasValue && !disabled && (
          <button
            type="button"
            className="ui-field__button"
            aria-label={`Clear ${name ?? 'selection'}`}
            onClick={() => {
              commit(isMultiple ? [] : undefined, isMultiple ? [] : undefined);
              setSearch('');
              inputRef.current?.focus();
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
        <span className="ui-field__affix ui-select__arrow" aria-hidden="true">
          {loading ? <LoaderCircle size={14} className="ui-select__spinner" /> : (suffixIcon ?? <ChevronDown size={14} />)}
        </span>
      </div>
      {render(
        <OptionList
          id={listId}
          label={name}
          choices={visible}
          activeIndex={activeIndex}
          isSelected={isSelected}
          isMultiple={isMultiple}
          onPick={pick}
          onHover={setMoved}
          empty={loading ? 'Loading…' : notFoundContent}
        />
      )}
    </>
  );
};

export const Select = Object.assign(SelectBase, { Option, OptGroup });
