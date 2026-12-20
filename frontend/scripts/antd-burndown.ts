import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const budget = 141;

// Existing exceptions are pinned to their exact imports so they cannot grow.
const exceptions = new Map([
  ['design-system/theme/antd-theme.ts', "import type { ThemeConfig } from 'antd';"],
  ['utils/confirm-action.tsx', "import { Input, Modal } from 'antd';"],
]);

export function auditImports(files: Iterable<[string, string]>, limit = budget) {
  const violations: string[] = [];
  let count = 0;
  for (const [file, text] of files) {
    if (!/antd|LegacyAntdControls/.test(text)) continue;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    let legacy = false;
    let violation = false;
    function visit(node: ts.Node) {
      const specifier =
        ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
          ? node.moduleSpecifier
          : ts.isCallExpression(node) &&
              (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
                (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
            ? node.arguments[0]
            : undefined;
      if (specifier && ts.isStringLiteralLike(specifier)) {
        if (/(^|\/)LegacyAntdControls$/.test(specifier.text)) legacy = true;
        if (
          /^antd($|\/)/.test(specifier.text) &&
          !file.startsWith('components/common/') &&
          node.getText(tree) !== exceptions.get(file)
        )
          violation = true;
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
    if (legacy) count++;
    if (violation) violations.push(file);
  }
  return { count, overBudget: count > limit, violations };
}

export function auditSource() {
  const source = resolve(import.meta.dirname, '../src');
  const files = readdirSync(source, { recursive: true })
    .map((file) => String(file).split('\\').join('/'))
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !/^(tests\/)|\.(test|spec)\./.test(file));
  return auditImports(files.map((file): [string, string] => [file, readFileSync(resolve(source, file), 'utf8')]));
}

if (
  process.argv[1] &&
  import.meta.url.startsWith('file:') &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { count, overBudget, violations } = auditSource();
  console.log(`LegacyAntdControls consumers: ${count} files (maximum ${budget})`);
  for (const file of violations) console.error(`${file}: use a common adapter instead of importing antd`);
  if (overBudget || violations.length) process.exitCode = 1;
}
