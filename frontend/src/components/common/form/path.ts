/** A field name: one key, or a path of keys and array indexes. Same shape as the old Ant Design `NamePath`. */
export type NamePath = string | number | ReadonlyArray<string | number>;
export type PathKey = string | number;

export const toPath = (name: NamePath): PathKey[] => (Array.isArray(name) ? [...name] : [name as PathKey]);

export const pathId = (path: ReadonlyArray<PathKey>): string => JSON.stringify(path.map(String));

export const getIn = (source: unknown, path: ReadonlyArray<PathKey>): any => {
  let current: any = source;
  for (const key of path) {
    if (current === null || current === undefined) return undefined;
    current = current[key as never];
  }
  return current;
};

const isIndex = (key: PathKey) => typeof key === 'number';

/** Returns a copy of `source` with `value` set at `path`; arrays and objects on the way are copied, never mutated. */
export const setIn = (source: any, path: ReadonlyArray<PathKey>, value: unknown): any => {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  const base = source === null || source === undefined || typeof source !== 'object' ? (isIndex(head) ? [] : {}) : source;
  const copy: any = Array.isArray(base) ? [...base] : { ...base };
  copy[head as never] = setIn(base[head as never], rest, value);
  return copy;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

/** Objects merge key by key; arrays and everything else are replaced. This is what `setFieldsValue` always did. */
export const mergeDeep = (target: any, patch: any): any => {
  if (!isPlainObject(target) || !isPlainObject(patch)) return patch;
  const out: Record<string, unknown> = { ...target };
  for (const key of Object.keys(patch)) out[key] = key in target ? mergeDeep(target[key], patch[key]) : patch[key];
  return out;
};
