import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the authored ownership scenario identical to the converter fixture', () => {
  const fixture = readFileSync(
    new URL('../fixtures/mirza-scenarios/ownership-v2.json', import.meta.url),
  );
  expect(createHash('sha256').update(fixture).digest('hex')).toBe(
    'ec053bd8f2d34eb04016d69a2052649394087c4bd06edce1408f3105bc2a1777',
  );
});
