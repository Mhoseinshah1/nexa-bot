import { PgBlockedCategoryLock } from '../../apps/api/src/modules/platform/providers/infrastructure/pg-blocked-category-lock.js';

const databaseUrl = process.env['BLOCKS_TEST_APP_URL'];
const replica = process.argv[2];
const requests = Number(process.argv[3]);
if (databaseUrl === undefined || replica === undefined || !Number.isSafeInteger(requests)) {
  throw new Error('Expected the isolated database URL, replica id and request count');
}

const lock = new PgBlockedCategoryLock(databaseUrl);
const release = new Promise<void>((resolve) => {
  process.once('message', () => resolve());
  process.once('disconnect', () => resolve());
});
let active = 0;
const results = await Promise.all(
  Array.from({ length: requests }, (_, index) =>
    lock.run(
      'https://panel.example.test',
      { kind: 'user', username: `${replica}-${index}` },
      async () => {
        active++;
        if (active === 4) process.send?.({ ready: true });
        await release;
        return true;
      },
    ),
  ),
);
process.send?.({
  admitted: results.filter(Boolean).length,
  busy: results.filter((value) => value === null).length,
});
process.disconnect?.();
