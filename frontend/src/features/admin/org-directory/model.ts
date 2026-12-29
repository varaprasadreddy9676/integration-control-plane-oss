/** Shared rules for the organization directory: tags, phone numbers and the org and unit forms. */

export interface EntityValues {
  /** Org ID (organizations) or RID (units). Only set when creating. */
  id: number | null;
  name: string;
  code: string;
  email: string;
  phone: string;
  address: string;
  tags: string;
  region: string;
  timezone: string;
}

export const EMPTY_ENTITY: EntityValues = { id: null, name: '', code: '', email: '', phone: '', address: '', tags: '', region: '', timezone: '' };

export type EntityErrors = Partial<Record<'id' | 'name' | 'code' | 'phone', string>>;

/** Comma separated tags, trimmed, with repeats (ignoring case) removed. */
export function parseTags(value: string): string[] {
  const seen = new Set<string>();
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
    .filter((tag) => {
      const key = tag.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

const PHONE = /^[+]?[\d\s().-]{6,20}$/;

export function validatePhone(value: string): string {
  const normalized = value.trim();
  if (!normalized) return '';
  return PHONE.test(normalized) ? '' : 'Invalid phone format';
}

/** What must be filled in before an organization or unit can be saved. */
export function validateEntity(kind: 'org' | 'unit', mode: 'create' | 'edit', values: EntityValues): EntityErrors {
  const errors: EntityErrors = {};
  if (kind === 'unit' && mode === 'create' && !values.id) errors.id = 'RID is required';
  if (!values.name.trim()) errors.name = 'Name is required';
  if (!values.code.trim()) errors.code = 'Code is required';
  const phone = validatePhone(values.phone);
  if (phone) errors.phone = phone;
  return errors;
}

/** The fields the API takes. A new entry leaves blanks out; an edit sends them, so clearing a field really clears it. */
export function entityPayload(values: EntityValues, mode: 'create' | 'edit') {
  const blank = mode === 'edit' ? null : undefined;
  const text = (value: string) => value.trim() || blank;
  const tags = parseTags(values.tags);
  return {
    name: values.name.trim(),
    code: values.code.trim(),
    email: text(values.email),
    phone: text(values.phone),
    address: text(values.address),
    tags: tags.length || mode === 'edit' ? tags : undefined,
    region: text(values.region),
    timezone: text(values.timezone),
  };
}

/** Why an organization cannot simply be deleted, and what deleting it anyway does. */
export function describeInUse(counts: { activeUsers?: number; integrations?: number } | undefined): string {
  const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? '' : 's'}`;
  const parts = [
    counts?.activeUsers ? count(counts.activeUsers, 'active user') : '',
    counts?.integrations ? count(counts.integrations, 'integration') : '',
  ].filter(Boolean);
  return `It still has ${parts.join(' and ') || 'users or integrations'}. The safe way is to move or remove them first, then delete the organization. If you delete it now, its users can no longer sign in and its integrations stop.`;
}

type Maybe = string | null | undefined;
export function entityFrom(source: { name?: Maybe; code?: Maybe; email?: Maybe; phone?: Maybe; address?: Maybe; tags?: string[] | null; region?: Maybe; timezone?: Maybe }, id: number | null = null): EntityValues {
  return {
    id,
    name: source.name || '',
    code: source.code || '',
    email: source.email || '',
    phone: source.phone || '',
    address: source.address || '',
    tags: (source.tags || []).join(', '),
    region: source.region || '',
    timezone: source.timezone || '',
  };
}

/** Organizations whose text fields contain the query and whose tags include every wanted tag. */
export function filterOrgs<T extends { orgId: number; tags?: string[] | null }>(orgs: T[], query: string, tagFilter: string): T[] {
  const q = query.trim().toLowerCase();
  const wanted = parseTags(tagFilter).map((t) => t.toLowerCase());
  return orgs.filter((org) => {
    const searchable = [org.orgId, (org as any).name, (org as any).code, (org as any).email, (org as any).phone, (org as any).address, (org as any).region, (org as any).timezone, ...(org.tags || [])]
      .filter((value) => value !== null && value !== undefined)
      .join(' ')
      .toLowerCase();
    const have = (org.tags || []).map((tag) => String(tag).toLowerCase());
    return (!q || searchable.includes(q)) && wanted.every((tag) => have.includes(tag));
  });
}
