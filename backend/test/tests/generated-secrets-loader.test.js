'use strict';

const { loadGeneratedSecrets } = require('../../src/utils/load-generated-secrets');

describe('generated-secrets-loader', () => {
  it('fills unset and empty values without overriding real environment values', () => {
    const env = { API_KEY: 'provided', JWT_SECRET: '', IGNORED: 'keep' };
    loadGeneratedSecrets({ env, readFile: () => 'API_KEY=generated\nJWT_SECRET="quoted value"\nNEW_VALUE=works\n' });
    expect(env).toEqual({ API_KEY: 'provided', JWT_SECRET: 'quoted value', IGNORED: 'keep', NEW_VALUE: 'works' });
  });

  it('ignores a missing generated secrets file', () => {
    expect(loadGeneratedSecrets({ env: {}, readFile: () => { const error = new Error('missing'); error.code = 'ENOENT'; throw error; } })).toBe(false);
  });

  it('handles blank lines and dotenv quoting', () => {
    const env = {};
    loadGeneratedSecrets({ env, readFile: () => '\n# generated\nMONGODB_URI="mongodb://user:p@ss@mongodb/db?x=1"\nEMPTY=\n' });
    expect(env).toMatchObject({ MONGODB_URI: 'mongodb://user:p@ss@mongodb/db?x=1', EMPTY: '' });
  });
});
