import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8');

// The public pages' Tailwind styles stay loaded after sign-in. Unless the order is set first, they flatten the console.
it("ranks the public pages' basic styles below the console's", () => {
  expect(read('main.tsx').match(/import '([^']+\.css)'/)?.[1]).toBe('./design-system/theme/layers.css');
  const order = (read('design-system/theme/layers.css').match(/@layer ([^;]+);/)?.[1] ?? '').split(', ');
  for (const name of ['theme', 'base']) {
    expect(order).toContain(name);
    expect(order.indexOf(name)).toBeLessThan(order.indexOf('reset'));
  }
  expect(order.indexOf('reset')).toBeGreaterThan(-1);
});
