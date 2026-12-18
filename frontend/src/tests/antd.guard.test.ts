import { expect, it } from 'vitest';
import { auditImports, auditSource } from '../../scripts/antd-burndown';

it('rejects new direct Ant Design imports outside common adapters', () => {
  const result = auditImports(
    [
      ['features/sample.tsx', "import {\n Button as Action\n} from 'antd';"],
      ['components/common/adapters/Sample.tsx', "import { Button } from 'antd';"],
    ],
    0
  );
  expect(result.violations).toEqual(['features/sample.tsx']);
});

it('counts legacy consumers once per file and fails above the budget', () => {
  const source = "import { Grid } from './LegacyAntdControls';\nimport type { MenuProps } from './LegacyAntdControls';";
  const files: [string, string][] = [['features/sample.tsx', source]];
  expect(auditImports(files, 1)).toMatchObject({ count: 1, overBudget: false });
  expect(auditImports(files, 0).overBudget).toBe(true);
});

it('keeps production imports within the legacy boundary and budget', () => {
  expect(auditSource()).toMatchObject({ violations: [], overBudget: false });
});
