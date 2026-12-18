import ts from 'typescript';
import { expect, it } from 'vitest';

const placeholder = /\bloading\s*(?:…|\.{3})|\bno\s+data\b/i;

it('rejects raw loading and no data placeholders in feature copy', () => {
  const files = import.meta.glob<string>(['../features/**/*.{ts,tsx,js,jsx}', '!**/*.{test,spec}.*'], {
    eager: true,
    query: '?raw',
    import: 'default',
  });
  expect(Object.keys(files).length).toBeGreaterThan(0);
  const violations: string[] = [];
  for (const [path, source] of Object.entries(files)) {
    if (!placeholder.test(source)) continue;
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      if (
        (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) &&
        placeholder.test(node.text)
      ) {
        violations.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  expect(violations).toEqual([]);
});
