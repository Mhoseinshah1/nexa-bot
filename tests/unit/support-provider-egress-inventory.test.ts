import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const sourceRoot = fileURLToPath(new URL('../../apps/api/src/', import.meta.url));

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && path.endsWith('.ts') ? [path] : [];
  });
}

it('keeps generation and connection tests of the support adapters behind the egress boundary', () => {
  const sources = sourceFiles(sourceRoot).map((path) => ({
    path: relative(sourceRoot, path).replaceAll('\\', '/'),
    content: readFileSync(path, 'utf8'),
  }));
  expect(
    sources
      .filter(({ content }) =>
        /\.generate\(\s*credential\b|\.testConnection\(\s*credential\b/u.test(content),
      )
      .map(({ path }) => path),
  ).toEqual(['modules/control/support-ai/application/provider-text-attempt.ts']);
  expect(
    sources
      .filter(({ content }) => /\bnew\s+(OpenAi|Anthropic|Gemini|Zai)Adapter\(/u.test(content))
      .map(({ path }) => path)
      .sort(),
  ).toEqual(['container.ts', 'support-ai-eval.cli.ts']);
});
