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

it('pins the shared healthy fixture used by converter compatibility', () => {
  const fixture = readFileSync(
    new URL('../fixtures/mirza-scenarios/converter-healthy.json', import.meta.url),
  );
  expect(createHash('sha256').update(fixture).digest('hex')).toBe(
    '29626cd5233e9995cebf2e463ed7b6b3359b4688df1dad81717a0ba397ef7997',
  );
});
