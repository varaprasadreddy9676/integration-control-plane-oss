import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { nodeText } from './fieldShared';

export type SelectValue = string | number | boolean | null;

export interface SelectOption {
  value?: SelectValue;
  label?: ReactNode;
  disabled?: boolean;
  title?: string;
  /** Turns this entry into a heading with its own options. */
  options?: readonly SelectOption[];
}

export interface OptionProps {
  value: SelectValue;
  disabled?: boolean;
  title?: string;
  label?: ReactNode;
  children?: ReactNode;
}

/** Declares a choice as a child of Select. It never renders by itself. */
export const Option = (_props: OptionProps) => null;
export const OptGroup = (_props: { label?: ReactNode; children?: ReactNode }) => null;

/** One selectable row, whichever way the caller declared it. */
export interface Choice {
  value: SelectValue;
  /** Shown in the list. */
  content: ReactNode;
  /** Shown in the closed field. */
  selected: ReactNode;
  text: string;
  disabled: boolean;
  title?: string;
  group?: ReactNode;
  /** The caller's own option, handed back to its callbacks. */
  raw: SelectOption;
}

/** Callers may name any field of their own option. */
const readProp = (raw: SelectOption, name: string) => (raw as Record<string, unknown>)[name];

const toChoice = (raw: SelectOption, content: ReactNode, selected: ReactNode, group?: ReactNode): Choice => {
  const text = nodeText(content) || nodeText(selected);
  return {
    value: raw.value ?? null,
    content,
    selected,
    text,
    disabled: Boolean(raw.disabled),
    title: raw.title ?? (typeof content === 'string' ? content : undefined),
    group,
    raw,
  };
};

const fromOptions = (options: readonly SelectOption[], group?: ReactNode): Choice[] =>
  options.flatMap((option) => {
    if (Array.isArray(option.options)) return fromOptions(option.options, option.label);
    const label = option.label ?? String(option.value);
    return [toChoice(option, label, label, group)];
  });

const fromChildren = (children: ReactNode, labelProp: string | undefined, group?: ReactNode): Choice[] =>
  Children.toArray(children).flatMap((child) => {
    if (!isValidElement(child)) return [];
    const element = child as ReactElement<OptionProps>;
    if (element.type === Fragment) return fromChildren(element.props.children, labelProp, group);
    if (element.type === OptGroup) return fromChildren(element.props.children, labelProp, element.props.label);
    const raw = { ...element.props } as SelectOption;
    const content = element.props.children ?? element.props.label ?? String(element.props.value);
    const selected = labelProp && labelProp !== 'children' ? ((readProp(raw, labelProp) as ReactNode) ?? content) : content;
    return [toChoice(raw, content, selected, group)];
  });

export const buildChoices = (options: readonly SelectOption[] | undefined, children: ReactNode, labelProp?: string): Choice[] =>
  options ? fromOptions(options) : fromChildren(children, labelProp);

export type FilterOption = boolean | ((input: string, option?: any) => boolean);

export const filterChoices = (choices: Choice[], search: string, filter?: FilterOption, filterProp?: string): Choice[] => {
  if (!search || filter === false) return choices;
  if (typeof filter === 'function') return choices.filter((choice) => filter(search, choice.raw));
  const needle = search.trim().toLowerCase();
  return choices.filter((choice) => {
    const own = filterProp && filterProp !== 'label' && filterProp !== 'children' ? readProp(choice.raw, filterProp) : undefined;
    const haystack = own !== undefined ? String(own) : filterProp ? choice.text : `${choice.text}\n${String(choice.value)}`;
    return haystack.toLowerCase().includes(needle);
  });
};

/** Splits typed or pasted text at any of the separators; null when it holds none. */
export const splitTokens = (text: string, separators: readonly string[] = []): string[] | null => {
  const used = separators.filter((separator) => text.includes(separator));
  if (!used.length) return null;
  return used
    .reduce<string[]>((parts, separator) => parts.flatMap((part) => part.split(separator)), [text])
    .map((part) => part.trim())
    .filter(Boolean);
};

/** The next row that can be chosen, wrapping at both ends; -1 when none can. */
export const nextEnabled = (choices: Choice[], from: number, direction: 1 | -1): number => {
  for (let step = 1; step <= choices.length; step += 1) {
    const index = (((from + direction * step) % choices.length) + choices.length) % choices.length;
    if (!choices[index].disabled) return index;
  }
  return -1;
};
