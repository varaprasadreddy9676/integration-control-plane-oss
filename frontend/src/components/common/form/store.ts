import { getIn, mergeDeep, type NamePath, type PathKey, pathId, setIn, toPath } from './path';
import { type FormRule, resolveRules, type Rule, validateValue } from './rules';

export interface FieldData {
  name: NamePath;
  value?: unknown;
  errors?: string[];
  touched?: boolean;
}

export interface FieldError {
  name: PathKey[];
  errors: string[];
}

export interface ValidateError {
  errorFields: FieldError[];
  values: any;
}

export interface FormInstance<Values = any> {
  getFieldValue: (name: NamePath) => any;
  getFieldsValue: (nameList?: true | ReadonlyArray<NamePath>) => Values;
  setFieldValue: (name: NamePath, value: unknown) => void;
  setFieldsValue: (values: Partial<Values> | Record<string, unknown>) => void;
  setFields: (fields: FieldData[]) => void;
  resetFields: (nameList?: NamePath[]) => void;
  validateFields: (nameList?: ReadonlyArray<NamePath>) => Promise<Values>;
  submit: () => void;
  isFieldsTouched: (nameList?: ReadonlyArray<NamePath> | boolean, allTouched?: boolean) => boolean;
  isFieldTouched: (name: NamePath) => boolean;
  getFieldError: (name: NamePath) => string[];
  getFieldsError: () => FieldError[];
}

interface Registration {
  path: PathKey[];
  label: string;
  rules: Rule[] | undefined;
  /** Fields that mount more than once (the same name in two places) keep one entry. */
  count: number;
}

export interface FormHandlers {
  onFinish?: (values: any) => void;
  onFinishFailed?: (info: ValidateError) => void;
  onValuesChange?: (changed: any, all: any) => void;
}

export interface FormStore<Values = any> extends FormInstance<Values> {
  subscribe: (listener: () => void) => () => void;
  /** Bumps whenever values, errors or the touched set change. */
  getVersion: () => number;
  setInitialValues: (values: unknown) => void;
  /** Fills a field's default without counting it as an edit. */
  setInitialField: (path: PathKey[], value: unknown) => void;
  register: (path: PathKey[], label: string, rules: Rule[] | undefined) => () => void;
  updateRegistration: (path: PathKey[], label: string, rules: Rule[] | undefined) => void;
  validateField: (path: PathKey[]) => Promise<string | null>;
  touch: (path: PathKey[]) => void;
  /** A change made by the person using the form: marks the field touched and reports `onValuesChange`. */
  userChange: (path: PathKey[], value: unknown) => void;
  /** Called by `Form`; kept in a ref so handlers can change without remounting. */
  handlers: FormHandlers;
  getStore: () => any;
  hasInitialValue: (path: PathKey[]) => boolean;
}

export const createFormStore = <Values = any>(): FormStore<Values> => {
  let values: any = {};
  let initial: any = {};
  let version = 0;
  const touched = new Set<string>();
  const errors = new Map<string, FieldError>();
  const registry = new Map<string, Registration>();
  const listeners = new Set<() => void>();
  const handlers: FormHandlers = {};
  const runId = new Map<string, number>();

  const emit = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  const labelOf = (reg: Registration) => reg.label || String(reg.path[reg.path.length - 1] ?? 'This field');

  const setValue = (path: PathKey[], value: unknown, markTouched: boolean) => {
    values = setIn(values, path, value);
    if (markTouched) touched.add(pathId(path));
  };

  const pickRegistered = (): any => {
    let out: any = {};
    for (const reg of registry.values()) {
      const value = getIn(values, reg.path);
      if (value !== undefined) out = setIn(out, reg.path, value);
    }
    return out;
  };

  // Setting a value from code marks the mounted fields it covers as touched, as the old library did.
  const touchRegisteredAround = (path: PathKey[]) => {
    for (const reg of registry.values()) {
      const shared = Math.min(reg.path.length, path.length);
      if (reg.path.slice(0, shared).every((key, i) => String(key) === String(path[i]))) touched.add(pathId(reg.path));
    }
  };

  const runValidation = async (reg: Registration): Promise<string | null> => {
    const id = pathId(reg.path);
    const token = (runId.get(id) ?? 0) + 1;
    runId.set(id, token);
    const rules = resolveRules(reg.rules, { getFieldValue: (name) => getIn(values, toPath(name)) });
    const message = await validateValue(rules as FormRule[], getIn(values, reg.path), labelOf(reg));
    // A newer run for the same field owns the error state.
    if (runId.get(id) === token) {
      if (message) errors.set(id, { name: reg.path, errors: [message] });
      else errors.delete(id);
    }
    return message;
  };

  const store: FormStore<Values> = {
    handlers,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
    getStore: () => values,
    setInitialValues(next) {
      initial = next ?? {};
      values = mergeDeep(initial, values);
    },
    hasInitialValue: (path) => getIn(initial, path) !== undefined,

    getFieldValue: (name) => getIn(values, toPath(name)),
    getFieldsValue(nameList) {
      if (nameList === true) return values;
      if (Array.isArray(nameList)) {
        let out: any = {};
        for (const name of nameList) out = setIn(out, toPath(name), getIn(values, toPath(name)));
        return out;
      }
      return pickRegistered();
    },
    setFieldValue(name, value) {
      const path = toPath(name);
      setValue(path, value, false);
      touchRegisteredAround(path);
      emit();
    },
    setInitialField(path, value) {
      setValue(path, value, false);
      emit();
    },
    setFieldsValue(patch) {
      values = mergeDeep(values, patch);
      for (const reg of registry.values()) if (getIn(patch, reg.path) !== undefined) touched.add(pathId(reg.path));
      emit();
    },
    setFields(fields) {
      for (const field of fields) {
        const path = toPath(field.name);
        if ('value' in field) setValue(path, field.value, field.touched === true);
        else if (field.touched === true) touched.add(pathId(path));
        if (field.touched === false) touched.delete(pathId(path));
        if (field.errors) {
          if (field.errors.length) errors.set(pathId(path), { name: path, errors: field.errors });
          else errors.delete(pathId(path));
        }
      }
      emit();
    },
    resetFields(nameList) {
      if (nameList?.length) {
        for (const name of nameList) {
          const path = toPath(name);
          values = setIn(values, path, getIn(initial, path));
          touched.delete(pathId(path));
          errors.delete(pathId(path));
        }
      } else {
        values = mergeDeep({}, initial);
        touched.clear();
        errors.clear();
      }
      emit();
    },
    async validateFields(nameList) {
      const pathsToCheck = nameList?.length ? new Set(nameList.map((name) => pathId(toPath(name)))) : null;
      const targets = [...registry.values()].filter((reg) => !pathsToCheck || pathsToCheck.has(pathId(reg.path)));
      const results = await Promise.all(targets.map(async (reg) => ({ reg, message: await runValidation(reg) })));
      emit();
      const failed = results.filter((result) => result.message);
      const picked = nameList?.length ? store.getFieldsValue(nameList) : pickRegistered();
      if (failed.length) {
        throw {
          errorFields: failed.map(({ reg, message }) => ({ name: reg.path, errors: [message as string] })),
          values: picked,
        } satisfies ValidateError;
      }
      return picked;
    },
    submit() {
      store
        .validateFields()
        .then((all) => handlers.onFinish?.(all))
        .catch((info: ValidateError) => {
          if (info && Array.isArray(info.errorFields)) handlers.onFinishFailed?.(info);
          else throw info;
        });
    },
    isFieldsTouched(nameList, allTouched) {
      const list = Array.isArray(nameList) ? nameList : null;
      if (!list) return touched.size > 0;
      const check = (name: NamePath) => touched.has(pathId(toPath(name)));
      return allTouched ? list.every(check) : list.some(check);
    },
    isFieldTouched: (name) => touched.has(pathId(toPath(name))),
    getFieldError: (name) => errors.get(pathId(toPath(name)))?.errors ?? [],
    getFieldsError: () => [...errors.values()],

    register(path, label, rules) {
      const id = pathId(path);
      const existing = registry.get(id);
      if (existing) {
        existing.count += 1;
        existing.label = label;
        existing.rules = rules;
      } else {
        registry.set(id, { path, label, rules, count: 1 });
      }
      return () => {
        const reg = registry.get(id);
        if (!reg) return;
        reg.count -= 1;
        if (reg.count <= 0) registry.delete(id);
        // Values stay in the store when a field unmounts, so a section that is
        // hidden and shown again keeps what was typed. Only its error goes.
        errors.delete(id);
      };
    },
    updateRegistration(path, label, rules) {
      const reg = registry.get(pathId(path));
      if (reg) {
        reg.label = label;
        reg.rules = rules;
      }
    },
    async validateField(path) {
      const reg = registry.get(pathId(path));
      if (!reg) return null;
      const message = await runValidation(reg);
      emit();
      return message;
    },
    touch(path) {
      touched.add(pathId(path));
    },
    userChange(path, value) {
      setValue(path, value, true);
      emit();
      handlers.onValuesChange?.(setIn({}, path, value), values);
    },
  };
  return store;
};

