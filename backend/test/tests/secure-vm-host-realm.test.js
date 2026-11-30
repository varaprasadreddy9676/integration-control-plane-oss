const { createSecureVM } = require('../../src/utils/secure-vm');

describe('SecureVM host realm', () => {
  test('does not freeze host prototypes (BSON can still assign "constructor" keys)', async () => {
    await createSecureVM({ timeout: 2000 }).run('return 1');
    expect(Object.isFrozen(Object.prototype)).toBe(false);
    const doc = {};
    expect(() => { doc.constructor = { prototype: { polluted: true } }; }).not.toThrow();
  });

  test('script-side prototype changes never reach the host', async () => {
    await createSecureVM({ timeout: 2000 }).run('Object.prototype.leak = 1; Array.prototype.leak = 1; return 1');
    expect({}.leak).toBeUndefined();
    expect([].leak).toBeUndefined();
  });

  test('standard intrinsics still work in scripts', async () => {
    const out = await createSecureVM({ timeout: 2000 }).run('return [JSON.stringify({a:1}), Math.max(1,2), parseInt("7"), new Date(0).getTime()]');
    expect(Array.from(out)).toEqual(['{"a":1}', 2, 7, 0]);
  });
});
