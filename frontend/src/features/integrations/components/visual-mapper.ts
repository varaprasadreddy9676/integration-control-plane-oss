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
const read = (payload: unknown, path: string) =>
  path.split('.').reduce((current: any, part) => current?.[part], payload);

export const evaluateMappingRow = (payload: unknown, row: MappingRow): unknown => {
  const first = row.source ? read(payload, row.source) : row.fixed;
  if (row.helper === 'uppercase' && first != null) return String(first).toUpperCase();
  if (row.helper === 'lowercase' && first != null) return String(first).toLowerCase();
  if (row.helper === 'trim' && first != null) return String(first).trim();
  if (row.helper === 'date format' && first != null) {
    const date = new Date(String(first));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (row.helper === 'number' && first !== '' && first != null) return Number(first);
  if ((first === '' || first == null) && row.helper === 'default if empty') return row.fixed;
  if (row.helper === 'join') return Array.isArray(first) ? first.join(row.fixed || ', ') : first;
  if (row.helper === 'lookup table value') {
    try {
      return (JSON.parse(row.fixed || '{}') as Record<string, unknown>)[String(first)] ?? first;
    } catch {
      return first;
    }
  }
  if (row.helper === 'concatenate two fields') return `${first ?? ''}${read(payload, row.secondSource || '') ?? ''}`;
  return first;
};

const expressionFor = (row: MappingRow) => {
  const first = row.source ? access(row.source) : JSON.stringify(row.fixed);
  switch (row.helper) {
    case 'uppercase':
      return `String(${first} ?? '').toUpperCase()`;
    case 'lowercase':
      return `String(${first} ?? '').toLowerCase()`;
    case 'trim':
      return `String(${first} ?? '').trim()`;
    case 'date format':
      return `((${first}) && !Number.isNaN(new Date(${first}).getTime()) ? new Date(${first}).toISOString() : null)`;
    case 'number':
      return `Number(${first})`;
    case 'default if empty':
      return `(${first} || ${JSON.stringify(row.fixed)})`;
    case 'join':
      return `Array.isArray(${first}) ? ${first}.join(${JSON.stringify(row.fixed || ', ')}) : ${first}`;
    case 'lookup table value': {
      let lookup: Record<string, unknown> = {};
      try {
        lookup = JSON.parse(row.fixed || '{}') as Record<string, unknown>;
      } catch {
        /* Keep an empty table until the JSON is valid. */
      }
      return `(${JSON.stringify(lookup)})[String(${first})] ?? ${first}`;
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
    .map((row) => `set(${JSON.stringify(row.output)}, ${expressionFor(row)});`);
  return `const result = {};\nconst set = (path, value) => { const parts = path.split('.'); let target = result; for (const part of parts.slice(0, -1)) target = target[part] = target[part] || {}; target[parts[parts.length - 1]] = value; };\n${assignments.join('\n')}\nreturn result;`;
};

export const mappingPreview = (payload: unknown, rows: MappingRow[]) => {
  const result: Record<string, any> = {};
  for (const row of rows) {
    if (!row.output.trim()) continue;
    const path = row.output.split('.');
    let target = result;
    for (const part of path.slice(0, -1)) {
      if (!target[part] || typeof target[part] !== 'object' || Array.isArray(target[part])) target[part] = {};
      target = target[part];
    }
    target[path[path.length - 1]] = evaluateMappingRow(payload, row);
  }
  return result;
};
