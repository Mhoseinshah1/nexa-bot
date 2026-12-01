import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LEGACY_NEVER_PAID_STATUSES } from '../../apps/api/src/modules/platform/legacy-importer/application/source-port';

// Both held-name migrations: 0355 (allocation, per physical namespace) and 0356 (reconcile,
// every importing tenant). Each must repeat the importer's and the compaction's vocabulary.
const MIGRATIONS = [
  'apps/api/drizzle/0355_legacy_held_name_guard.sql',
  'apps/api/drizzle/0356_legacy_name_guard_scopes.sql',
];

describe.each(MIGRATIONS)('%s', (file) => {
  const migration = readFileSync(file, 'utf8');

  it('uses the importer’s exact never-paid statuses for held names', () => {
    const excluded = [...migration.matchAll(/a\.status NOT IN \(([^)]+)\)/gu)];
    expect(excluded.length).toBeGreaterThan(0);
    for (const match of excluded) {
      expect([...match[1]!.matchAll(/'([^']+)'/gu)].map((value) => value[1])).toEqual(
        LEGACY_NEVER_PAID_STATUSES,
      );
    }
  });

  it('treats exactly the compaction repository’s finished imports as finished', () => {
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
});
