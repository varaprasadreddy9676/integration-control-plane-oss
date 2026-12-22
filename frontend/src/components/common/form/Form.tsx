import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Info } from 'lucide-react';
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  type CSSProperties,
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { type NamePath, type PathKey, getIn, pathId, toPath } from './path';
import type { Rule } from './rules';
import { createFormStore, type FormInstance, type FormStore, type ValidateError } from './store';
import './form.css';

const StoreContext = createContext<FormStore | null>(null);
/** Inside a `Form.List`, item names are relative to the list. */
const PrefixContext = createContext<PathKey[]>([]);
const StatusContext = createContext<{ status?: 'error'; errors: string[] }>({ errors: [] });

const asStore = (form: FormInstance): FormStore => form as FormStore;

/** antd showed a field's `tooltip` as an info icon with the text on hover; keep that, never print it beside the label. */
function FieldHelp({ text, label }: { text: ReactNode; label: ReactNode }) {
  return (
    <Tooltip content={text}>
      <button type="button" className="icp-form-item__tip" aria-label={`More information${typeof label === 'string' ? ` about ${label}` : ''}`}>
        <Info size={14} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

export const useForm = <Values = any>(form?: FormInstance<Values>): [FormInstance<Values>] => {
  const ref = useRef<FormStore<Values> | null>(null);
  if (!ref.current) ref.current = (form as FormStore<Values> | undefined) ?? createFormStore<Values>();
  return [ref.current];
};

export const useFormInstance = <Values = any>(): FormInstance<Values> => {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useFormInstance must be used inside a Form');
  return store as FormInstance<Values>;
};

export const useFormItemStatus = () => {
  const { status } = useContext(StatusContext);
  return { status };
};

const noop = () => () => {};

/** Reads one field and re-renders only when that value changes. */
export const useWatch = <T = any>(name: NamePath, formOrOptions?: FormInstance | { form?: FormInstance; preserve?: boolean }): T => {
  const ctx = useContext(StoreContext);
  const given =
    formOrOptions && 'getFieldValue' in formOrOptions ? (formOrOptions as FormInstance) : (formOrOptions as { form?: FormInstance } | undefined)?.form;
  const store = given ? asStore(given) : ctx;
  const path = toPath(name);
  return useSyncExternalStore(
    store ? store.subscribe : noop,
    () => (store ? getIn(store.getStore(), path) : undefined),
    () => undefined
  ) as T;
};

export interface FormProps<Values = any> {
  form?: FormInstance<Values>;
  initialValues?: Partial<Values> | Record<string, unknown>;
  onFinish?: (values: Values) => void;
  onFinishFailed?: (info: ValidateError) => void;
  onValuesChange?: (changed: any, all: Values) => void;
  layout?: 'vertical' | 'horizontal' | 'inline';
  /** Pass `false` to render no <form> element (use inside another form). */
  component?: false | 'form';
  disabled?: boolean;
  name?: string;
  size?: string;
  requiredMark?: boolean | 'optional';
  scrollToFirstError?: boolean | ScrollIntoViewOptions;
  autoComplete?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

const FormRoot = ({
  form,
  initialValues,
  onFinish,
  onFinishFailed,
  onValuesChange,
  layout = 'vertical',
  component,
  name,
  autoComplete,
  scrollToFirstError,
  className,
  style,
  children,
}: FormProps) => {
  const [instance] = useForm(form);
  const store = asStore(instance);
  useState(() => {
    store.setInitialValues(initialValues);
    return null;
  });
  store.handlers.onFinish = onFinish;
  store.handlers.onFinishFailed = (info) => {
    if (scrollToFirstError && info.errorFields[0]) {
      const target = document.getElementById(info.errorFields[0].name.join('_'));
      target?.scrollIntoView?.(typeof scrollToFirstError === 'object' ? scrollToFirstError : undefined);
      target?.focus?.({ preventScroll: true });
    }
    onFinishFailed?.(info);
  };
  store.handlers.onValuesChange = onValuesChange;

  const content = <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
  if (component === false) return content;
  return (
    <form
      noValidate
      name={name}
      autoComplete={autoComplete}
      className={`icp-form icp-form--${layout}${className ? ` ${className}` : ''}`}
      style={style}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        store.submit();
      }}
    >
      {content}
    </form>
  );
};

type GetValue = (...args: any[]) => unknown;

const defaultGetValue = (valuePropName: string, args: unknown[]) => {
  const first = args[0] as { target?: Record<string, unknown> } | undefined;
  if (first && typeof first === 'object' && 'target' in first && first.target && typeof first.target === 'object' && valuePropName in first.target) {
    return first.target[valuePropName];
  }
  return first;
};

export interface FormItemProps {
  name?: NamePath;
  label?: ReactNode;
  rules?: Rule[];
  valuePropName?: string;
  /** Maps the stored value to the props handed to the control (replaces `valuePropName`). */
  getValueProps?: (value: any) => Record<string, unknown>;
  initialValue?: unknown;
  noStyle?: boolean;
  /** Re-render the item when any field changes (children may be a function of the form). */
  shouldUpdate?: boolean | ((prev: any, next: any) => boolean);
  dependencies?: NamePath[];
  hidden?: boolean;
  extra?: ReactNode;
  required?: boolean;
  help?: ReactNode;
  validateStatus?: 'error' | 'warning' | 'success' | 'validating' | '';
  tooltip?: ReactNode;
  normalize?: (value: any, prev: any, all: any) => any;
  getValueFromEvent?: GetValue;
  trigger?: string;
  validateTrigger?: string | string[] | false;
  htmlFor?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode | ((form: FormInstance) => ReactNode);
}

const labelText = (label: ReactNode, path: PathKey[] | null) =>
  typeof label === 'string' ? label : String(path ? (path[path.length - 1] ?? '') : '');

const FormItem = ({
  name,
  label,
  rules,
  valuePropName = 'value',
  getValueProps,
  initialValue,
  noStyle,
  shouldUpdate,
  dependencies,
  hidden,
  extra,
  required,
  help,
  validateStatus,
  tooltip,
  normalize,
  getValueFromEvent,
  trigger = 'onChange',
  validateTrigger,
  htmlFor,
  className,
  style,
  children,
}: FormItemProps) => {
  const store = useContext(StoreContext);
  const prefix = useContext(PrefixContext);
  const path = name === undefined ? null : [...prefix, ...toPath(name)];
  const idKey = path ? pathId(path) : '';
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const text = labelText(label, path);

  const wantsAll = Boolean(shouldUpdate) || typeof children === 'function' || Boolean(dependencies?.length);
  useSyncExternalStore(
    store && wantsAll ? store.subscribe : noop,
    () => (store && wantsAll ? store.getVersion() : 0),
    () => 0
  );
  const value = useSyncExternalStore(
    store && path ? store.subscribe : noop,
    () => (store && path ? getIn(store.getStore(), path) : undefined),
    () => undefined
  );
  const error = useSyncExternalStore(
    store && path ? store.subscribe : noop,
    () => (store && path ? (store.getFieldError(path)[0] ?? '') : ''),
    () => ''
  );

  // Register while mounted: only mounted fields are validated and submitted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: idKey stands for path
  useEffect(() => {
    if (!store || !path) return;
    return store.register(path, text, rulesRef.current);
  }, [store, idKey]);
  useEffect(() => {
    if (store && path) store.updateRegistration(path, text, rules);
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on mount
  useLayoutEffect(() => {
    if (store && path && initialValue !== undefined && store.getFieldValue(path) === undefined) {
      store.setInitialField(path, initialValue);
    }
  }, [store, idKey]);

  const depValues = dependencies && store ? JSON.stringify(dependencies.map((dep) => getIn(store.getStore(), toPath(dep)))) : '';
  const depsSeen = useRef(depValues);
  useEffect(() => {
    if (!store || !path || !dependencies?.length) return;
    if (depsSeen.current !== depValues) {
      depsSeen.current = depValues;
      if (store.isFieldTouched(path) || error) void store.validateField(path);
    }
  });

  const hasRequiredRule = (rules ?? []).some((rule) => typeof rule !== 'function' && rule.required);
  const isRequired = required ?? hasRequiredRule;
  const status = validateStatus === 'error' || error ? ('error' as const) : undefined;
  const errors = error ? [error] : [];
  const fieldId = htmlFor ?? (path ? path.join('_') : undefined);
  const validateOn = validateTrigger === false ? [] : [validateTrigger ?? 'onChange'].flat();
  const validatesOnChange = validateOn.includes(trigger) && (rules?.length ?? 0) > 0;

  const handleChange = useCallback(
    (...args: unknown[]) => {
      if (!store || !path) return;
      const prev = store.getFieldValue(path);
      let next = getValueFromEvent ? getValueFromEvent(...args) : defaultGetValue(valuePropName, args);
      if (normalize) next = normalize(next, prev, store.getStore());
      store.userChange(path, next);
      if (validatesOnChange) void store.validateField(path);
    },
    // biome-ignore lint/correctness/useExhaustiveDependencies: path is keyed by idKey
    [store, idKey, getValueFromEvent, normalize, valuePropName, validatesOnChange]
  );

  const resolved = typeof children === 'function' ? (children as (form: FormInstance) => ReactNode)(store as FormInstance) : children;
  let control: ReactNode = resolved;
  if (path && store) {
    const only = Children.toArray(resolved);
    if (only.length === 1 && isValidElement(only[0])) {
      const child = only[0] as ReactElement<Record<string, any>>;
      const own = child.props[trigger] as ((...args: unknown[]) => void) | undefined;
      const extraTriggers: Record<string, (...args: unknown[]) => void> = {};
      if ((rules?.length ?? 0) > 0) {
        for (const event of validateOn) {
          if (event === trigger) continue;
          const original = child.props[event] as ((...args: unknown[]) => void) | undefined;
          extraTriggers[event] = (...args: unknown[]) => {
            void store.validateField(path);
            original?.(...args);
          };
        }
      }
      control = cloneElement(child, {
        id: child.props.id ?? fieldId,
        ...(getValueProps ? getValueProps(value) : { [valuePropName]: value }),
        ...extraTriggers,
        [trigger]: (...args: unknown[]) => {
          handleChange(...args);
          own?.(...args);
        },
      });
    }
  }

  const statusValue = { status, errors };
  const wrapped = <StatusContext.Provider value={statusValue}>{control}</StatusContext.Provider>;

  if (noStyle) return hidden ? <div hidden>{wrapped}</div> : wrapped;

  return (
    <div
      className={`icp-form-item${status ? ' icp-form-item--error' : ''}${className ? ` ${className}` : ''}`}
      style={hidden ? { ...style, display: 'none' } : style}
    >
      {label !== undefined && label !== null && label !== false && (
        <div className="icp-form-item__label">
          <label htmlFor={fieldId}>
            {label}
            {isRequired && (
              <span className="icp-form-item__required" aria-hidden="true">
                {' '}
                *
              </span>
            )}
          </label>
          {tooltip ? <FieldHelp text={tooltip} label={label} /> : null}
        </div>
      )}
      <div className="icp-form-item__control">
        {wrapped}
        {error ? (
          <div className="icp-form-item__error console-text-error" role="alert">
            {error}
          </div>
        ) : help ? (
          <div className="icp-form-item__help">{help}</div>
        ) : null}
        {extra && <div className="icp-form-item__extra">{extra}</div>}
      </div>
    </div>
  );
};
FormItem.useStatus = useFormItemStatus;

export interface ListField {
  name: number;
  key: number;
  fieldKey: number;
}
export interface ListOperations {
  add: (defaultValue?: unknown, index?: number) => void;
  remove: (index: number | number[]) => void;
  move: (from: number, to: number) => void;
}

const FormList = ({
  name,
  initialValue,
  rules,
  children,
}: {
  name: NamePath;
  initialValue?: unknown[];
  rules?: Rule[];
  children: (fields: ListField[], operations: ListOperations, meta: { errors: ReactNode[] }) => ReactNode;
}) => {
  const store = useContext(StoreContext);
  const prefix = useContext(PrefixContext);
  const path = [...prefix, ...toPath(name)];
  const idKey = pathId(path);
  const list = useSyncExternalStore(
    store ? store.subscribe : noop,
    () => (store ? getIn(store.getStore(), path) : undefined),
    () => undefined
  ) as unknown[] | undefined;
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: idKey stands for path
  useEffect(() => {
    if (!store) return;
    return store.register(path, String(path[path.length - 1] ?? ''), rulesRef.current);
  }, [store, idKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on mount
  useLayoutEffect(() => {
    if (store && initialValue !== undefined && store.getFieldValue(path) === undefined) store.setInitialField(path, initialValue);
  }, [store, idKey]);

  const items = Array.isArray(list) ? list : [];
  while (keys.current.length < items.length) keys.current.push(nextKey.current++);
  if (keys.current.length > items.length) keys.current.length = items.length;

  const write = (next: unknown[]) => store?.userChange(path, next);
  const operations: ListOperations = {
    add: (defaultValue, index) => {
      const next = [...items];
      const at = index === undefined || index < 0 || index > next.length ? next.length : index;
      next.splice(at, 0, defaultValue);
      keys.current.splice(at, 0, nextKey.current++);
      write(next);
    },
    remove: (index) => {
      const drop = new Set(Array.isArray(index) ? index : [index]);
      keys.current = keys.current.filter((_, i) => !drop.has(i));
      write(items.filter((_, i) => !drop.has(i)));
    },
    move: (from, to) => {
      if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return;
      const next = [...items];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      const nextKeys = [...keys.current];
      const [movedKey] = nextKeys.splice(from, 1);
      nextKeys.splice(to, 0, movedKey);
      keys.current = nextKeys;
      write(next);
    },
  };
  const fields = items.map((_, index) => ({ name: index, key: keys.current[index], fieldKey: keys.current[index] }));
  const errors = store ? store.getFieldError(path) : [];

  return <PrefixContext.Provider value={path}>{children(fields, operations, { errors })}</PrefixContext.Provider>;
};

type FormComponent = typeof FormRoot & {
  Item: typeof FormItem;
  List: typeof FormList;
  useForm: typeof useForm;
  useWatch: typeof useWatch;
  useFormInstance: typeof useFormInstance;
};
export const Form = FormRoot as FormComponent;
Form.Item = FormItem;
Form.List = FormList;
Form.useForm = useForm;
Form.useWatch = useWatch;
Form.useFormInstance = useFormInstance;
