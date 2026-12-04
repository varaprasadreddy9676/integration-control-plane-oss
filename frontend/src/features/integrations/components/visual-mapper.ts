export type MappingHelper =
  | 'None'
  | 'uppercase'
  | 'lowercase'
  | 'trim'
  | 'date format'
  | 'number'
  | 'default if empty'
  | 'join'
  | 'lookup table value'
  | 'concatenate two fields';
export type MappingRow = {
  output: string;
  source: string;
  secondSource?: string;
  fixed: string;
  helper: MappingHelper;
};
export type MappingDefinition = { version: 1; rows: MappingRow[] };

export const MAPPING_HELPERS: MappingHelper[] = [
  'None',
  'uppercase',
  'lowercase',
  'trim',
  'date format',
  'number',
  'default if empty',
  'join',
  'lookup table value',
  'concatenate two fields',
];

export const sourcePaths = (value: unknown, prefix = ''): string[] => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return prefix ? [prefix] : [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return child && typeof child === 'object' && !Array.isArray(child) ? sourcePaths(child, path) : [path];
  });
};

const access = (source: string) =>
  `payload${source
    .split('.')
    .map((part) => `?.[${JSON.stringify(part)}]`)
    .join('')}`;
// The generated script is the single source of truth: the preview runs the exact same code that
// is saved and executed on delivery, so what you see is what is sent.
// Helpers keep missing values missing (null) instead of inventing "" or 0.
const RUNTIME = [
  'const isEmpty = (v) => v === undefined || v === null || v === "";',
  'const str = (v, f) => (v === undefined || v === null ? null : f(String(v)));',
  'const num = (v) => { if (isEmpty(v)) return null; const n = Number(v); return Number.isNaN(n) ? null : n; };',
  'const isoDate = (v) => { if (isEmpty(v)) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };',
  'const result = {};',
  'const set = (path, value) => { const parts = path.split("."); let target = result; for (const part of parts.slice(0, -1)) { if (part === "__proto__" || part === "constructor" || part === "prototype") return; if (!target[part] || typeof target[part] !== "object") target[part] = {}; target = target[part]; } const last = parts[parts.length - 1]; if (last === "__proto__" || last === "constructor" || last === "prototype") return; target[last] = value === undefined ? null : value; };',
].join('\n');

const expressionFor = (row: MappingRow) => {
  const first = row.source ? access(row.source) : JSON.stringify(row.fixed);
  switch (row.helper) {
    case 'uppercase':
      return `str(${first}, (s) => s.toUpperCase())`;
    case 'lowercase':
      return `str(${first}, (s) => s.toLowerCase())`;
    case 'trim':
      return `str(${first}, (s) => s.trim())`;
    case 'date format':
      return `isoDate(${first})`;
    case 'number':
      return `num(${first})`;
    case 'default if empty':
      return `(isEmpty(${first}) ? ${JSON.stringify(row.fixed)} : ${first})`;
    case 'join':
      return `(Array.isArray(${first}) ? ${first}.join(${JSON.stringify(row.fixed || ', ')}) : ${first})`;
    case 'lookup table value': {
      let lookup: Record<string, unknown> = {};
      try {
        lookup = JSON.parse(row.fixed || '{}') as Record<string, unknown>;
      } catch {
        /* Keep an empty table until the JSON is valid. */
      }
      return `(Object.prototype.hasOwnProperty.call(${JSON.stringify(lookup)}, String(${first})) ? (${JSON.stringify(lookup)})[String(${first})] : ${first})`;
    }
    case 'concatenate two fields':
      return `String(${first} ?? '') + String(${access(row.secondSource || '')} ?? '')`;
    default:
      return first;
  }
};

export const mappingToScript = (rows: MappingRow[]) => {
  const assignments = rows
    .filter((row) => row.output.trim())
    .map((row) => `set(${JSON.stringify(row.output.trim())}, ${expressionFor(row)});`);
  return `${RUNTIME}\n${assignments.join('\n')}\nreturn result;`;
};

/** Runs the generated script on the sample payload. Throws with the script's own error. */
export const runMappingScript = (payload: unknown, rows: MappingRow[]): unknown =>
  // biome-ignore lint/security/noGlobalEval: previews the exact script the user is about to save, in their own browser.
  new Function('payload', mappingToScript(rows))(payload);

export const mappingPreview = (payload: unknown, rows: MappingRow[]) => runMappingScript(payload, rows) as Record<string, unknown>;

/** One row's value, from the same generated script. */
export const evaluateMappingRow = (payload: unknown, row: MappingRow): unknown => {
  if (!row.output.trim()) return undefined;
  const value = mappingPreview(payload, [{ ...row, output: 'value' }]);
  return (value as Record<string, unknown>).value;
};
