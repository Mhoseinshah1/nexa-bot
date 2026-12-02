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

/** Plan v3 §10.1: S01–S37, byte-identical with mirza-to-nexa/tests/fixtures/scenarios. */
const SCENARIOS = new URL('../fixtures/mirza-scenarios/', import.meta.url);
const manifest = readFileSync(new URL('MANIFEST.sha256', SCENARIOS), 'utf8');

it('pins the shared scenario manifest (the converter pins the same bytes)', () => {
  expect(createHash('sha256').update(manifest).digest('hex')).toBe(
    'acd73ab5fbd6d700fcb49f6c1ca5f2ebb8650cab5f956b893d5deea1ea7e2de8',
  );
});

it('keeps every authored scenario identical to its manifest line and well-formed', () => {
  const lines = manifest
    .trim()
    .split('\n')
    .map((line) => line.split(/\s+/u));
  expect(lines.length).toBeGreaterThanOrEqual(28);
  for (const [hash, name] of lines) {
    const bytes = readFileSync(new URL(name!, SCENARIOS));
    expect(createHash('sha256').update(bytes).digest('hex'), name).toBe(hash);
    const scenario = JSON.parse(bytes.toString('utf8')) as {
      id: string;
      mirza: { invoices: { key: string; owner: string }[] };
      expected: {
        repair: Record<string, { kind: string; owner?: string }>;
        visible: Record<string, string[]>;
      };
    };
    const keys = scenario.mirza.invoices.map((invoice) => invoice.key).sort();
    expect(Object.keys(scenario.expected.repair).sort(), scenario.id).toEqual(keys);
    for (const [key, outcome] of Object.entries(scenario.expected.repair)) {
      // The only owner a repair may ever choose is the invoice's own legacy user.
      if (outcome.kind !== 'UNRESOLVED') {
        expect(outcome.owner, `${scenario.id} ${key}`).toBe(
          scenario.mirza.invoices.find((invoice) => invoice.key === key)?.owner,
        );
      }
    }
  }
  for (let n = 1; n <= 28; n += 1) {
    expect(manifest, `S${String(n).padStart(2, '0')}`).toContain(
      `s${String(n).padStart(2, '0')}.json`,
    );
  }
});
