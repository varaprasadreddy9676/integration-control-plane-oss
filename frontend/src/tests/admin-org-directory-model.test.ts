import { describe, expect, it } from 'vitest';
import { describeInUse, EMPTY_ENTITY, entityPayload, filterOrgs, parseTags, validateEntity, validatePhone } from '../features/admin/org-directory/model';
import { parseOrigins } from '../features/admin/org-directory/PortalProfilesDrawer';

describe('organization directory rules', () => {
  it('parses tags, trimming blanks and repeats regardless of case', () => {
    expect(parseTags(' pilot, EU ,pilot,, eu ')).toEqual(['pilot', 'EU']);
    expect(parseTags('')).toEqual([]);
  });

  it('accepts blank and well formed phone numbers and rejects the rest', () => {
    expect(validatePhone('')).toBe('');
    expect(validatePhone('+1 (555) 010-0100')).toBe('');
    expect(validatePhone('abc')).toBe('Invalid phone format');
    expect(validatePhone('12')).toBe('Invalid phone format');
  });

  it('requires a name and code, and a RID only for a new unit', () => {
    expect(validateEntity('org', 'create', EMPTY_ENTITY)).toEqual({ name: 'Name is required', code: 'Code is required' });
    expect(validateEntity('unit', 'create', EMPTY_ENTITY).id).toBe('RID is required');
    expect(validateEntity('unit', 'edit', EMPTY_ENTITY).id).toBeUndefined();
    expect(validateEntity('org', 'create', { ...EMPTY_ENTITY, name: 'A', code: 'B', phone: 'x' })).toEqual({ phone: 'Invalid phone format' });
  });

  it('leaves blanks out for a new entry, and sends them to clear a field when editing', () => {
    expect(entityPayload({ ...EMPTY_ENTITY, name: ' Northstar ', code: ' NS ', tags: 'a, A, b' }, 'create')).toEqual({
      name: 'Northstar',
      code: 'NS',
      email: undefined,
      phone: undefined,
      address: undefined,
      tags: ['a', 'b'],
      region: undefined,
      timezone: undefined,
    });
    expect(entityPayload({ ...EMPTY_ENTITY, name: 'N', code: 'C' }, 'edit')).toEqual({ name: 'N', code: 'C', email: null, phone: null, address: null, tags: [], region: null, timezone: null });
  });

  it('says in plain words what keeps an organization from being deleted', () => {
    expect(describeInUse({ activeUsers: 1, integrations: 3 })).toMatch(/^It still has 1 active user and 3 integrations\./);
    expect(describeInUse({ activeUsers: 0, integrations: 1 })).toMatch(/^It still has 1 integration\./);
  });

  it('filters organizations by text and by every wanted tag', () => {
    const orgs = [
      { orgId: 1, name: 'North Clinic', region: 'ap-north', tags: ['pilot', 'eu'] },
      { orgId: 2, name: 'South Clinic', region: 'ap-south', tags: ['pilot'] },
    ];
    expect(filterOrgs(orgs, 'north', '').map((o) => o.orgId)).toEqual([1]);
    expect(filterOrgs(orgs, '', 'pilot').map((o) => o.orgId)).toEqual([1, 2]);
    expect(filterOrgs(orgs, '', 'PILOT, eu').map((o) => o.orgId)).toEqual([1]);
    expect(filterOrgs(orgs, '2', '').map((o) => o.orgId)).toEqual([2]);
  });

  it('splits allowed origins on commas', () => {
    expect(parseOrigins(' https://a.example.test, ,https://b.example.test ')).toEqual(['https://a.example.test', 'https://b.example.test']);
  });
});
