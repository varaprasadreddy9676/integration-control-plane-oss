import { describe, it, expect } from 'vitest';
import { authConfigToSave } from '../utils/auth-config';

const held = { tokenEndpoint: 'https://old.test', tokenLocation: 'query', tokenQueryParamName: 'key' };
const shown = { tokenEndpoint: 'https://new.test' };

describe('saving sign-in settings', () => {
  it('keeps settings that have no field, and takes the edited ones', () => {
    expect(authConfigToSave(true, held, shown)).toEqual({ ...held, tokenEndpoint: 'https://new.test' });
  });

  it('lets a field be cleared', () => {
    expect(authConfigToSave(true, held, { tokenEndpoint: '' })).toMatchObject({ tokenEndpoint: '' });
  });

  it('drops the old settings when the sign-in type changes', () => {
    expect(authConfigToSave(false, held, { apiKey: 'k' })).toEqual({ apiKey: 'k' });
  });

  it('keeps everything when the section was never opened', () => {
    expect(authConfigToSave(true, held, undefined)).toEqual(held);
  });
});
