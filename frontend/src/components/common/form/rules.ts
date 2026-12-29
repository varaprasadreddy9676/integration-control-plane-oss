import type { NamePath } from './path';

export interface RuleContext {
  getFieldValue: (name: NamePath) => any;
}

export interface FormRule {
  required?: boolean;
  message?: string;
  type?: 'string' | 'number' | 'email' | 'url' | 'array' | 'boolean';
  whitespace?: boolean;
  min?: number;
  max?: number;
  len?: number;
  pattern?: RegExp;
  validator?: (rule: FormRule, value: any) => Promise<void | unknown> | void;
}
export type Rule = FormRule | ((context: RuleContext) => FormRule);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

const isUrl = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'ftp:';
  } catch {
    return false;
  }
};

/** A number, or typed text that is one: some inputs hand over what was typed as text. */
const asNumber = (value: unknown): number | null => {
  if (typeof value === 'string' && value.trim() !== '') value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const sizeOf = (value: unknown) => (typeof value === 'number' ? value : (value as { length?: number })?.length ?? 0);

/**
 * Runs one rule against a value. Returns an error message, or null when the value passes.
 * Like the old library, an empty optional value skips every rule except `required`.
 */
export const runRule = async (rule: FormRule, value: unknown, label: string): Promise<string | null> => {
  const fail = (fallback: string) => rule.message ?? fallback;

  if (rule.required && (isEmpty(value) || (typeof value === 'string' && rule.whitespace && value.trim() === ''))) {
    return fail(`${label} is required`);
  }
  if (isEmpty(value) && !rule.validator) return null;

  if (rule.whitespace && typeof value === 'string' && value.trim() === '') return fail(`${label} cannot be empty`);
  if (rule.type === 'email' && !(typeof value === 'string' && EMAIL.test(value))) return fail(`${label} is not a valid email`);
  if (rule.type === 'url' && !(typeof value === 'string' && isUrl(value))) return fail(`${label} is not a valid URL`);
  if (rule.type === 'number') {
    const number = asNumber(value);
    if (number === null) return fail(`${label} must be a number`);
    // min and max are about the number itself, not the length of the text.
    value = number;
  }
  if (rule.type === 'array' && !Array.isArray(value)) return fail(`${label} must be a list`);
  if (rule.type === 'boolean' && typeof value !== 'boolean') return fail(`${label} must be true or false`);

  if (rule.len !== undefined && sizeOf(value) !== rule.len) return fail(`${label} must be exactly ${rule.len}`);
  if (rule.min !== undefined && sizeOf(value) < rule.min) return fail(`${label} must be at least ${rule.min}`);
  if (rule.max !== undefined && sizeOf(value) > rule.max) return fail(`${label} must be at most ${rule.max}`);
  if (rule.pattern && typeof value === 'string' && !rule.pattern.test(value)) return fail(`${label} is not in the expected format`);

  if (rule.validator) {
    try {
      await rule.validator(rule, value);
    } catch (error) {
      const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      return rule.message ?? (text || `${label} is not valid`);
    }
  }
  return null;
};

export const resolveRules = (rules: ReadonlyArray<Rule> | undefined, context: RuleContext): FormRule[] =>
  (rules ?? []).map((rule) => (typeof rule === 'function' ? rule(context) : rule));

/** Returns the first message from a list of rules, or null. */
export const validateValue = async (rules: FormRule[], value: unknown, label: string): Promise<string | null> => {
  for (const rule of rules) {
    const message = await runRule(rule, value, label);
    if (message) return message;
  }
  return null;
};
