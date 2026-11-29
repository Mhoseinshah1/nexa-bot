import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PgBlockedCategoryLock } from '../../apps/api/src/modules/platform/providers/infrastructure/pg-blocked-category-lock';
import { testAppDatabaseUrl } from './harness';

describe('the shared PostgreSQL RickPanel category writer lock', () => {
  it('serializes equivalent upstream URLs and the same user across replicas', async () => {
    const lock = new PgBlockedCategoryLock(testAppDatabaseUrl());
    const anotherReplica = new PgBlockedCategoryLock(testAppDatabaseUrl());
    const user = { kind: 'user', username: randomUUID() } as const;
    const base = 'https://rickpanel.example.test/provider';
    await expect(
      lock.run(base, user, async (owns) => {
        expect(await owns()).toBe(true);
        expect(
          await anotherReplica.run('https://alias.example.test', user, async () => 'aliased'),
        ).toBeNull();
        expect(
          await anotherReplica.run(base + '/', user, async () => 'competing writer'),
        ).toBeNull();
        expect(
          await anotherReplica.run(
            base,
            { ...user, username: 'different' },
            async () => 'independent',
          ),
        ).toBe('independent');
        return 'holder';
      }),
    ).resolves.toBe('holder');
    expect(await anotherReplica.run(base, user, async () => 'next writer')).toBe('next writer');
  });

  it('releases an administrator lock if the work throws', async () => {
    const lock = new PgBlockedCategoryLock(testAppDatabaseUrl());
    const subject = { kind: 'admin', username: randomUUID() } as const;
    const base = 'https://rickpanel.example.test';
    await expect(
      lock.run(base, subject, async () => {
        throw new Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    expect(await lock.run(base, subject, async () => 'available')).toBe('available');
  });
});
