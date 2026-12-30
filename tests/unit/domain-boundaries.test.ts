import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Types cross a layer boundary too. Parse module references so comments and
// MIME types such as application/json cannot look like dependencies.
function outwardImports(text: string): string[] {
  const paths: string[] = [];
  function visit(node: ts.Node): void {
    if (
      ts.isStringLiteralLike(node) &&
      /(?:^|\/)(?:application|infrastructure|surfaces)(?:\/|$)/u.test(node.text)
    ) {
      const parent = node.parent;
      if (
        ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
          parent.moduleSpecifier === node) ||
        (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
        ts.isExternalModuleReference(parent) ||
        (ts.isCallExpression(parent) &&
          parent.arguments[0] === node &&
          (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(parent.expression) && parent.expression.text === 'require')))
      )
        paths.push(node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile('domain.ts', text, ts.ScriptTarget.Latest, true));
  return paths;
}

it('detects runtime and type dependencies without matching unrelated text', () => {
  expect(
    outwardImports(`
    import type {
      A
    } from '../../other/application/a.js';
    export { run } from '../application/b.js';
    import '../infrastructure/c.js';
    type D = import('../application/d.js').D;
    const lazy = import('../../../surfaces/e.js');
    import { f } from '../domain/f.js';
    const mime = 'application/json';
    // import '../application/comment.js';
  `),
  ).toEqual([
    '../../other/application/a.js',
    '../application/b.js',
    '../infrastructure/c.js',
    '../application/d.js',
    '../../../surfaces/e.js',
  ]);
});

it('keeps domain modules independent of application, infrastructure and surfaces', () => {
  const root = 'apps/api/src/modules';
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (path) => path.split(sep).includes('domain') && path.endsWith('.ts'),
  );
  expect(files.length).toBeGreaterThan(0);
  expect(
    files.flatMap((file) =>
      outwardImports(readFileSync(join(root, file), 'utf8')).map((path) => file + ' -> ' + path),
    ),
  ).toEqual([]);
});
