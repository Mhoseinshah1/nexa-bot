import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { LEGACY_NEVER_PAID_STATUSES } from '../../apps/api/src/modules/platform/legacy-importer/application/source-port';

it('uses the importer’s exact never-paid statuses for held names', () => {
  const migration = readFileSync('apps/api/drizzle/0355_legacy_held_name_guard.sql', 'utf8');
  const excluded = /a\.status NOT IN \(([^)]+)\)/u.exec(migration)?.[1];
  expect([...excluded!.matchAll(/'([^']+)'/gu)].map((match) => match[1])).toEqual(
    LEGACY_NEVER_PAID_STATUSES,
  );
});

it('treats exactly the compaction repository’s finished imports as finished', () => {
  const migration = readFileSync('apps/api/drizzle/0355_legacy_held_name_guard.sql', 'utf8');
  const repository = readFileSync(
    'apps/api/src/modules/platform/legacy-compaction/infrastructure/drizzle-legacy-compaction.repository.ts',
    'utf8',
  );
  const done = /const IMPORT_DONE = \[([^\]]+)\]/u.exec(repository)?.[1];
  const expected = [...done!.matchAll(/'([^']+)'/gu)].map((match) => match[1]);
  const used = [...migration.matchAll(/i\.status IN \(([^)]+)\)/gu)].map((match) =>
    [...match[1]!.matchAll(/'([^']+)'/gu)].map((value) => value[1]),
  );
  expect(used.length).toBeGreaterThan(0);
  for (const statuses of used) expect(statuses).toEqual(expected);
});
