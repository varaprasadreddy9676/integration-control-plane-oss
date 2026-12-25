import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import packageJson from '../../package.json';

const source = join(import.meta.dirname, '..');

// The console moved off Ant Design (issue #40): use components/common/controls or Astryx.
it('keeps Ant Design out of the console', () => {
  const packages = Object.keys({ ...packageJson.dependencies, ...packageJson.devDependencies });
  expect(packages.filter((name) => /^(antd|@ant-design\/|rc-)/.test(name))).toEqual([]);

  const offenders = readdirSync(source, { recursive: true })
    .map(String)
    .filter((file) => /\.(css|[jt]sx?)$/.test(file) && !file.endsWith('antd.guard.test.ts'))
    .filter((file) => /['"](antd|@ant-design|rc-[a-z]+)[/'"]|\.ant-[a-z]/.test(readFileSync(join(source, file), 'utf8')));
  expect(offenders).toEqual([]);
});
