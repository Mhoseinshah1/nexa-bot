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
